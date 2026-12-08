'use server';

import {
    db, collection, query, where, getDocs, addDoc, getCountFromServer, doc, getDoc, writeBatch, serverTimestamp, setDoc, deleteDoc, updateDoc, deleteField, increment, Timestamp, type DocumentData, type QueryDocumentSnapshot,
} from './server/db';
import type { HouseholdMember, User, UserRole } from '@/types/meal';
import { generate30DayPlan } from './ai';
import { householdDaysFromPlan, type PlanDay } from './planDays';
import { chefsOf, mergeDays } from './mealDays';
import { resetHouseholdResponsibilities, clearMemberAssignments } from './server/household';
import { deleteFoodLog } from './server/foodLog';
import { verifyGoogleIdentityToken } from './server/idToken';
import { dummyVerify, hashSecret, temporaryPassword, verifySecret } from './server/password';
import { claimData, claimsOf, isLoginClaimed, loginClaimRef, releaseLoginClaims } from './server/loginClaims';
import { checkSignup, formatPhone, isAcceptablePassword, parseLoginId, type LoginId, type SignupField } from './loginId';
import {
    clearPendingSignup,
    clearSessionCookies,
    pendingLogin,
    readPendingSignup,
    type PendingSignup,
    readSessionCookieWithToken,
    verifySessionToken,
    writePendingSignup,
    writeSessionCookie,
    writeSessionTokenCookie,
    type AuthMethod,
    type VerifiedSession,
} from './server/session';
import {
    COOKS_COLLECTION,
    MEMBERS_COLLECTION,
    USERS_COLLECTION,
    accessBlockFor,
    buildUser,
    collectionForRole,
    ensureHouseCredentials,
    getSessionUser,
    householdIdFor,
    loadAccount,
    randomDigits,
    randomLetters,
} from './server/currentUser';
import { authorizeHousehold, isAdminIdentity, isAppAdmin, isSafeDocId } from './server/guards';
import { isRevoked } from './server/revokedSessions';
import { recordHouseEvent, recordLogin, recordLoginFailure } from './server/tracking';
import { actorFromUser } from './actor';
import { accessBlock } from './platform/logic';

/** What a suspended person is told when they try to sign in. */
const BLOCKED_MESSAGE = {
    user_suspended: 'This account has been suspended. Please contact the app admin.',
    house_suspended: 'This household has been suspended. Please contact the app admin.',
} as const;

/** A Google sign-in that found an account made with a phone number and password. */
const PASSWORD_ACCOUNT_MESSAGE = 'This email belongs to an account that signs in with a phone number and password. Choose “Sign in with phone or email” instead.';

/** The user as sent to the browser, with the display-only global admin flag and how they signed in. */
function forClient(user: User, amr: AuthMethod): User {
    return { ...user, appAdmin: isAdminIdentity(user, amr), signedInWith: amr };
}

const identityOf = (user: User) => ({ uid: user.uid, role: user.role, householdId: user.householdId });

/** Diet categories offered in onboarding and on the profile page. */
const DIET_CATEGORIES = ['Healthy', 'Vegan', 'Indian', 'Balanced', 'Protein-Heavy', 'Flexible'];

/** Wrong PIN/password attempts before an account is locked for LOCKOUT_MS. */
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

/**
 * Derive the household ID for a user.
 * Owners (role 'user') use their own uid; members/cooks use their linkedUserId.
 */
function getHouseholdId(role: UserRole, uid: string, linkedUserId?: string): string {
    return householdIdFor(role, uid, linkedUserId);
}

function normalizeDietCategory(category?: string | null): string | null {
    if (typeof category !== 'string') return null;
    const wanted = category.trim().toLowerCase();
    return DIET_CATEGORIES.find(c => c.toLowerCase() === wanted) ?? null;
}

type FoundAccount = { role: UserRole; snap: QueryDocumentSnapshot<DocumentData> };

/** Find an account by email; owners take precedence over members, then cooks. */
async function findAccountByEmail(email: string): Promise<FoundAccount | null> {
    if (typeof email !== 'string' || !email || email.length > 320) return null;
    const byEmail = (collectionName: string) =>
        getDocs(query(collection(db, collectionName), where('email', '==', email)));
    const [owners, members, cooks] = await Promise.all([
        byEmail(USERS_COLLECTION),
        byEmail(MEMBERS_COLLECTION),
        byEmail(COOKS_COLLECTION),
    ]);
    if (!owners.empty) return { role: 'user', snap: owners.docs[0] };
    if (!members.empty) return { role: 'member', snap: members.docs[0] };
    if (!cooks.empty) return { role: 'cook', snap: cooks.docs[0] };
    return null;
}

/** Find the owner or member who signs in with this phone number (password accounts only). */
async function findAccountByLoginPhone(phone: string): Promise<FoundAccount | null> {
    const byPhone = (collectionName: string) =>
        getDocs(query(collection(db, collectionName), where('loginPhone', '==', phone)));
    const [owners, members] = await Promise.all([byPhone(USERS_COLLECTION), byPhone(MEMBERS_COLLECTION)]);
    if (!owners.empty) return { role: 'user', snap: owners.docs[0] };
    if (!members.empty) return { role: 'member', snap: members.docs[0] };
    return null;
}

/** The owner or member a "phone or email" sign-in names. Emails are also tried as typed (older accounts kept their case). */
async function findAccountForLogin(id: LoginId, typed: string): Promise<FoundAccount | null> {
    if (id.kind === 'phone') return findAccountByLoginPhone(id.value);
    const found = await findAccountByEmail(id.value);
    if (found || typed.trim() === id.value) return found;
    return findAccountByEmail(typed.trim());
}

/** Which of a new password account's sign-in ids someone already uses, if any. */
async function takenLoginId(phone: string, email: string | null): Promise<'phone_taken' | 'email_taken' | null> {
    const [phoneClaimed, phoneAccount, emailClaimed, emailAccount] = await Promise.all([
        isLoginClaimed('phone', phone),
        findAccountByLoginPhone(phone),
        email ? isLoginClaimed('email', email) : false,
        email ? findAccountByEmail(email) : null,
    ]);
    if (phoneClaimed || phoneAccount) return 'phone_taken';
    if (emailClaimed || emailAccount) return 'email_taken';
    return null;
}

/** The account a pending sign-up already has: a double submit, or someone else got there first. */
async function accountForPending(pending: PendingSignup): Promise<FoundAccount | null> {
    if (pending.method === 'password') {
        return (await findAccountByLoginPhone(pending.phone!)) ?? (pending.email ? await findAccountByEmail(pending.email) : null);
    }
    return findAccountByEmail(pending.email!);
}

/**
 * May this pending sign-up simply sign in to the account it found? A Google
 * sign-up never enters a password account. A password sign-up only enters
 * the account it made itself (a double submit carries the same hash).
 */
function pendingOwns(pending: PendingSignup, data: DocumentData): boolean {
    if (pending.method === 'password') return !!pending.passwordHash && data.passwordHash === pending.passwordHash;
    return data.signupMethod !== 'password';
}

const authMethodOf = (pending: PendingSignup): AuthMethod => (pending.method === 'password' ? 'password' : 'google');

/** Fields a new owner or member gets from how they signed up. */
function signupFields(pending: PendingSignup): DocumentData {
    if (pending.method !== 'password') {
        return { email: pending.email, phoneNumber: process.env.NEXT_PUBLIC_HOUSE_OWNER_PHONE || '' };
    }
    return {
        email: pending.email ?? null,
        phoneNumber: pending.phone,
        loginPhone: pending.phone,
        passwordHash: pending.passwordHash,
        signupMethod: 'password',
    };
}

/**
 * Save a new owner or member. A password account is written with its
 * sign-in claims in one batch, which fails if another account took the
 * phone or email meanwhile.
 */
async function createAccount(collectionName: string, role: UserRole, data: DocumentData): Promise<string> {
    const ref = doc(collection(db, collectionName));
    const batch = writeBatch(db);
    batch.create(ref, data);
    for (const { kind, value } of claimsOf(data)) batch.create(loginClaimRef(kind, value), claimData(ref.id, role, kind));
    await batch.commit();
    return ref.id;
}

/**
 * Issue a session for an existing account after a real sign-in, and return
 * the user (with its session token). Callers check accessBlockFor first.
 */
async function startSession(role: UserRole, uid: string, data: DocumentData, amr: AuthMethod): Promise<User> {
    await ensureHouseCredentials(role, uid, data);
    const user = buildUser(role, uid, data);
    const sessionToken = await writeSessionCookie(user, amr);
    await clearPendingSignup();
    await recordLogin(identityOf(user), amr);
    return forClient({ ...user, sessionToken }, amr);
}

export type GoogleLoginResult =
    | { status: 'ok'; user: User }
    | { status: 'needs_onboarding'; email: string; displayName?: string; photoURL?: string }
    | { status: 'error'; error: string };

/**
 * Login via Google. `idToken` is the Firebase ID token from signInWithPopup
 * (or a Google ID token from the mobile app's native sign-in); it is verified
 * on the server and the email inside it is the only identity trusted.
 *
 * Unknown emails get a short-lived signed "pending sign-up" cookie and are
 * sent to onboarding, which reads the verified email from that cookie.
 */
export async function loginWithGoogle(idToken: string): Promise<GoogleLoginResult> {
    try {
        const identity = await verifyGoogleIdentityToken(idToken);
        if (!identity) {
            await recordLoginFailure('google', 'verify_failed');
            return { status: 'error', error: 'We could not verify your Google sign-in. Please try again.' };
        }

        const account = await findAccountByEmail(identity.email);
        if (!account) {
            await writePendingSignup({ method: 'google', email: identity.email, displayName: identity.name, photoURL: identity.picture });
            return { status: 'needs_onboarding', email: identity.email, displayName: identity.name, photoURL: identity.picture };
        }

        const { role, snap } = account;
        const data: DocumentData = { ...snap.data() };
        // Someone who signed up with a phone number and password signs in with it.
        if (data.signupMethod === 'password') {
            await recordLoginFailure('google', 'password_account', { uid: snap.id, role, householdId: householdIdFor(role, snap.id, data.linkedUserId) });
            return { status: 'error', error: PASSWORD_ACCOUNT_MESSAGE };
        }
        const block = await accessBlockFor(role, snap.id, data);
        if (block) {
            await recordLoginFailure('google', 'suspended', { uid: snap.id, role, householdId: householdIdFor(role, snap.id, data.linkedUserId) });
            return { status: 'error', error: BLOCKED_MESSAGE[block] };
        }
        const updates: DocumentData = {};
        if (identity.name && data.displayName !== identity.name) updates.displayName = identity.name;
        if (identity.picture && data.photoURL !== identity.picture) updates.photoURL = identity.picture;
        if (Object.keys(updates).length > 0) {
            await setDoc(doc(db, collectionForRole(role), snap.id), updates, { merge: true });
            Object.assign(data, updates);
        }

        return { status: 'ok', user: await startSession(role, snap.id, data, 'google') };
    } catch (error) {
        console.error('Google login error:', error);
        await recordLoginFailure('google', 'server_error');
        return { status: 'error', error: 'Sign-in failed. Please try again.' };
    }
}

/**
 * Start a sign-up with a phone number and password (no Google account
 * needed). Nothing is saved yet: like a Google sign-in for someone new, it
 * leaves a short-lived signed cookie (the password only as a hash, sealed)
 * and the person goes on to onboarding to create or join a household.
 */
export type PasswordSignupResult =
    | { status: 'ok'; login: string; displayName: string }
    | { status: 'error'; error: SignupField | 'phone_taken' | 'email_taken' | 'failed' };

export async function startPasswordSignup(input: { name: string; phone: string; email?: string; password: string }): Promise<PasswordSignupResult> {
    try {
        const checked = checkSignup(input && typeof input === 'object' ? input : {});
        if (!checked.ok) return { status: 'error', error: checked.field };
        const { name, phone, email } = checked.details;
        const taken = await takenLoginId(phone, email);
        if (taken) return { status: 'error', error: taken };
        await writePendingSignup({
            method: 'password',
            phone,
            email: email ?? undefined,
            displayName: name,
            passwordHash: await hashSecret(input.password),
        });
        return { status: 'ok', login: phone, displayName: name };
    } catch (error) {
        console.error('Password sign-up error:', error);
        return { status: 'error', error: 'failed' };
    }
}

export type PasswordLoginResult =
    | { status: 'ok'; user: User }
    | { status: 'error'; error: 'invalid' | 'user_suspended' | 'house_suspended' | 'failed' };

/**
 * Sign in an owner or member with their phone number or email and password.
 * A wrong id and a wrong password get the same answer; five wrong passwords
 * lock the account for 15 minutes (checkCredential). Cooks use their PIN.
 */
export async function loginWithPassword(login: string, password: string): Promise<PasswordLoginResult> {
    const invalid = { status: 'error', error: 'invalid' } as const;
    try {
        if (typeof password !== 'string' || !password || password.length > 1024 || typeof login !== 'string') return invalid;
        const id = parseLoginId(login);
        const account = id ? await findAccountForLogin(id, login) : null;
        if (!account || account.role === 'cook') {
            await dummyVerify(password);
            await recordLoginFailure('password', 'unknown_account');
            return invalid;
        }
        const { role, snap } = account;
        const data = snap.data();
        const who = { uid: snap.id, role, householdId: householdIdFor(role, snap.id, data.linkedUserId) };
        const lockedUntil = toMillis(data.authLockedUntil);
        if (!(await checkCredential(snap, password, 'password'))) {
            await recordLoginFailure('password', lockedUntil && lockedUntil > Date.now() ? 'locked' : 'bad_credentials', who);
            return invalid;
        }
        const block = await accessBlockFor(role, snap.id, data);
        if (block) {
            await recordLoginFailure('password', 'suspended', who);
            return { status: 'error', error: block };
        }
        return { status: 'ok', user: await startSession(role, snap.id, { ...data }, 'password') };
    } catch (error) {
        console.error('Password login error:', error);
        await recordLoginFailure('password', 'server_error');
        return { status: 'error', error: 'failed' };
    }
}

/**
 * Create a new household for someone signing up (with Google, or a phone
 * number and password). Optionally generates a 30-day meal plan based on
 * the chosen category.
 *
 * Who they are comes from the verified pending sign-up (loginWithGoogle or
 * startPasswordSignup); the arguments are kept for compatibility, and an
 * `email` that isn't the pending sign-in id is rejected.
 */
export async function createNewHousehold(email: string, category?: string, displayName?: string, photoURL?: string): Promise<User | null> {
    void displayName; void photoURL; // taken from the verified sign-up instead
    try {
        const pending = await readPendingSignup();
        if (!pending) {
            console.warn('[auth] createNewHousehold: no verified sign-up pending');
            return null;
        }
        if (email && email.toLowerCase() !== pendingLogin(pending).toLowerCase()) {
            console.warn('[auth] createNewHousehold: sign-in id does not match the pending sign-up');
            return null;
        }
        const amr = authMethodOf(pending);

        // Already registered (double submit, or invited meanwhile) — just sign in.
        const existing = await accountForPending(pending);
        if (existing) {
            const data = existing.snap.data();
            if (!pendingOwns(pending, data)) {
                console.warn('[auth] createNewHousehold: the sign-in id belongs to another account');
                return null;
            }
            if (await accessBlockFor(existing.role, existing.snap.id, data)) return null;
            return await startSession(existing.role, existing.snap.id, { ...data }, amr);
        }

        const dietCategory = normalizeDietCategory(category);
        const houseCode = randomLetters(6);
        const housePin = randomDigits(6);

        const newUserData = {
            ...signupFields(pending),
            displayName: pending.displayName || null,
            photoURL: pending.photoURL || null,
            role: 'user',
            createdAt: new Date(),
            houseCode,
            housePin,
            dietCategory,
        };
        const householdId = await createAccount(USERS_COLLECTION, 'user', newUserData);

        // If a category was provided, generate 30 days of meals
        if (dietCategory) {
            try {
                let plan: PlanDay[] = [];
                const categoryDocId = dietCategory.toLowerCase().trim();
                const categoryTemplateRef = doc(db, 'category_templates', categoryDocId);
                const categoryTemplateSnap = await getDoc(categoryTemplateRef);

                if (categoryTemplateSnap.exists()) {
                    // Use static template data from Firestore
                    plan = categoryTemplateSnap.data().plan as PlanDay[];
                } else {
                    // Generate using AI and save statically for future users
                    plan = await generate30DayPlan(dietCategory);
                    if (plan && plan.length > 0) {
                        await setDoc(categoryTemplateRef, {
                            category: dietCategory,
                            plan: plan,
                            created_at: serverTimestamp()
                        });
                    }
                }

                const isVegetarian = dietCategory.toLowerCase() === 'vegan' || dietCategory.toLowerCase() === 'vegetarian';
                const days = householdDaysFromPlan(plan, isVegetarian);
                if (days.length > 0) {
                    const batch = writeBatch(db);
                    const mealsCollectionName = `households/${householdId}/meals`;

                    for (const day of days) {
                        batch.set(doc(db, mealsCollectionName, day.id), {
                            ...day,
                            date: "unknown", // It's a template generic day
                            day_of_week: "Unknown",
                            created_at: serverTimestamp(),
                            updated_at: serverTimestamp(),
                        });
                    }
                    await batch.commit();
                }
            } catch (planError) {
                console.error("Failed to generate or save meal plan:", planError);
                // Continue despite failure to not block user creation
            }
        }

        const user = buildUser('user', householdId, newUserData);
        const sessionToken = await writeSessionCookie(user, amr);
        await clearPendingSignup();
        await recordHouseEvent('house_created', identityOf(user));
        await recordLogin(identityOf(user), amr);
        return forClient({ ...user, sessionToken }, amr);
    } catch (error) {
        console.error('Create new household error:', error);
        return null;
    }
}

/**
 * Join an existing household as a member (with Google, or a phone number and
 * password). Like createNewHousehold, the identity comes from the verified
 * pending sign-up.
 */
export async function joinHousehold(email: string, houseCode: string, housePin: string, displayName?: string, photoURL?: string): Promise<{ success: boolean; user?: User; error?: string }> {
    void displayName; void photoURL; // taken from the verified sign-up instead
    try {
        const pending = await readPendingSignup();
        if (!pending || (email && email.toLowerCase() !== pendingLogin(pending).toLowerCase())) {
            return { success: false, error: 'Your sign-in has expired. Please sign in with Google again.' };
        }
        const amr = authMethodOf(pending);

        const existing = await accountForPending(pending);
        if (existing) {
            const data = existing.snap.data();
            if (!pendingOwns(pending, data)) {
                return { success: false, error: pending.method === 'password' ? 'This phone number or email already has an account. Sign in with it instead.' : PASSWORD_ACCOUNT_MESSAGE };
            }
            const block = await accessBlockFor(existing.role, existing.snap.id, data);
            if (block) return { success: false, error: BLOCKED_MESSAGE[block] };
            const user = await startSession(existing.role, existing.snap.id, { ...data }, amr);
            return { success: true, user };
        }

        const code = typeof houseCode === 'string' ? houseCode.trim().toUpperCase() : '';
        const pin = typeof housePin === 'string' ? housePin.trim() : '';
        if (!code || !pin || code.length > 32 || pin.length > 32) {
            return { success: false, error: 'Invalid House ID or PIN.' };
        }

        // Find the owner with matching houseCode and housePin
        const usersRef = collection(db, USERS_COLLECTION);
        const q = query(usersRef, where('houseCode', '==', code), where('housePin', '==', pin));
        const querySnapshot = await getDocs(q);

        if (querySnapshot.empty) {
            return { success: false, error: 'Invalid House ID or PIN.' };
        }

        const ownerDoc = querySnapshot.docs[0];
        const ownerId = ownerDoc.id;
        if (accessBlock({ houseStatus: ownerDoc.data().houseStatus })) {
            return { success: false, error: BLOCKED_MESSAGE.house_suspended };
        }

        // Create the new member
        const newMemberData = {
            ...signupFields(pending),
            displayName: pending.displayName || null,
            photoURL: pending.photoURL || null,
            role: 'member',
            createdAt: new Date(),
            linkedUserId: ownerId,
        };

        const memberId = await createAccount(MEMBERS_COLLECTION, 'member', newMemberData);

        try {
            await resetHouseholdResponsibilities(ownerId);
        } catch (redistErr) {
            console.error('Failed to redistribute responsibilities after joinHousehold:', redistErr);
        }

        const user = buildUser('member', memberId, newMemberData);
        const sessionToken = await writeSessionCookie(user, amr);
        await clearPendingSignup();
        await recordHouseEvent('house_joined', identityOf(user));
        await recordLogin(identityOf(user), amr);

        return { success: true, user: forClient({ ...user, sessionToken }, amr) };
    } catch (error) {
        console.error('Join household error:', error);
        return { success: false, error: 'An error occurred while joining.' };
    }
}

function toMillis(value: unknown): number | null {
    if (value instanceof Timestamp) return value.toMillis();
    if (value && typeof value === 'object' && typeof (value as { seconds?: unknown }).seconds === 'number') {
        return (value as { seconds: number }).seconds * 1000;
    }
    return null;
}

/**
 * Check a password or PIN for one account document, with a lockout after
 * repeated failures. On success, legacy plaintext values are replaced by a
 * hash (one-time migration on login) and the failure counter is cleared.
 */
async function checkCredential(snap: QueryDocumentSnapshot<DocumentData>, secret: string, kind: 'password' | 'pin'): Promise<boolean> {
    const data = snap.data();
    const lockedUntil = toMillis(data.authLockedUntil);
    if (lockedUntil && lockedUntil > Date.now()) {
        await dummyVerify(secret);
        return false;
    }

    const hashField = kind === 'pin' ? 'pinHash' : 'passwordHash';
    const legacyRaw = kind === 'pin' ? (data.pin ?? data.password) : data.password;
    const legacyValue = typeof legacyRaw === 'number' ? String(legacyRaw) : legacyRaw;
    const result = await verifySecret(secret, data[hashField], legacyValue);

    if (!result.ok) {
        const failures = (typeof data.authFailures === 'number' ? data.authFailures : 0) + 1;
        const update: DocumentData = failures >= MAX_FAILED_ATTEMPTS
            ? { authFailures: 0, authLockedUntil: Timestamp.fromMillis(Date.now() + LOCKOUT_MS) }
            : { authFailures: increment(1) };
        await updateDoc(snap.ref, update).catch(err => console.error('[auth] could not record failed attempt', err));
        return false;
    }

    const update: DocumentData = {};
    if (data.authFailures) update.authFailures = deleteField();
    if (data.authLockedUntil) update.authLockedUntil = deleteField();
    const plaintextFields = kind === 'pin' ? ['pin', 'password'] : ['password'];
    const hasPlaintext = plaintextFields.some(f => data[f] !== undefined);
    if (result.needsRehash || hasPlaintext) {
        update[hashField] = await hashSecret(secret);
        for (const f of plaintextFields) {
            if (data[f] !== undefined) update[f] = deleteField();
        }
    }
    if (Object.keys(update).length > 0) {
        await updateDoc(snap.ref, update).catch(err => console.error('[auth] could not update credential record', err));
    }
    return true;
}

/**
 * Login with email and password (Firestore-based). Not used by the current
 * UI (owners/members sign in with Google); kept for compatibility.
 */
export async function loginWithEmail(email: string, password: string): Promise<User | null> {
    try {
        if (typeof password !== 'string' || !password) return null;
        const account = await findAccountByEmail(email);
        if (!account) {
            await dummyVerify(password);
            return null;
        }
        if (!(await checkCredential(account.snap, password, 'password'))) return null;
        return await startSession(account.role, account.snap.id, { ...account.snap.data() }, 'password');
    } catch (error) {
        console.error('Login error:', error);
        return null;
    }
}

/**
 * Login with Phone Number and PIN (Firestore-based) for Cooks
 */
export async function loginWithPhoneAndPin(phoneNumber: string, pin: string): Promise<User | null> {
    try {
        if (typeof phoneNumber !== 'string' || typeof pin !== 'string' || !pin) return null;
        const candidates = Array.from(new Set([phoneNumber, phoneNumber.trim()])).filter(p => p && p.length <= 32);
        if (candidates.length === 0) return null;

        const querySnapshot = await getDocs(
            query(collection(db, COOKS_COLLECTION), where('phoneNumber', 'in', candidates))
        );
        if (querySnapshot.empty) {
            await dummyVerify(pin);
            await recordLoginFailure('pin', 'unknown_account');
            return null; // Cook not found or invalid PIN
        }

        for (const cookDoc of querySnapshot.docs) {
            const data = cookDoc.data();
            const lockedUntil = toMillis(data.authLockedUntil);
            if (await checkCredential(cookDoc, pin, 'pin')) {
                const block = await accessBlockFor('cook', cookDoc.id, data);
                if (block) {
                    await recordLoginFailure('pin', 'suspended', { uid: cookDoc.id, role: 'cook', householdId: householdIdFor('cook', cookDoc.id, data.linkedUserId) });
                    return null;
                }
                return await startSession('cook', cookDoc.id, { ...data }, 'pin');
            }
            if (querySnapshot.size === 1) {
                const reason = lockedUntil && lockedUntil > Date.now() ? 'locked' : 'bad_credentials';
                await recordLoginFailure('pin', reason, { uid: cookDoc.id, role: 'cook', householdId: householdIdFor('cook', cookDoc.id, data.linkedUserId) });
                return null;
            }
        }
        await recordLoginFailure('pin', 'bad_credentials');
        return null;
    } catch (error) {
        console.error('Cook Login error:', error);
        return null;
    }
}

/**
 * Get current authenticated user (from the verified session cookie).
 */
export async function getCurrentUser(): Promise<User | null> {
    try {
        return await getSessionUser();
    } catch (error) {
        console.error('getCurrentUser error:', error);
        return null;
    }
}

/**
 * Check if user is authenticated
 */
export async function isAuthenticated(): Promise<boolean> {
    const user = await getCurrentUser();
    return !!user;
}

/**
 * Re-check a verified session against Firestore and issue a fresh token.
 * If Firestore can't be reached, the still-valid token is kept as-is rather
 * than logging the user out over a transient error.
 */
async function renewSession(session: VerifiedSession, originalToken?: string): Promise<User | null> {
    let account: User | null;
    const revoked = isRevoked(session);
    try {
        account = await loadAccount(session.user.role, session.user.uid);
    } catch (error) {
        if (await revoked) {
            await clearSessionCookies();
            return null;
        }
        console.error('Session refresh: account lookup failed; keeping current session', error);
        if (originalToken) await writeSessionTokenCookie(originalToken);
        return forClient({ ...session.user, sessionToken: originalToken } as User, session.amr);
    }
    if (!account || (await revoked)) {
        // Removed, suspended by a global admin, or signed out.
        await clearSessionCookies();
        return null;
    }
    // Renewing the cookie is not a sign-in, so it isn't recorded as one.
    const sessionToken = await writeSessionCookie(account, session.amr, session.authAt);
    return forClient({ ...account, sessionToken }, session.amr);
}

/**
 * Refresh current session from db and roll the signed cookie forward.
 * Returns the user including `sessionToken` for the iOS PWA fallback.
 */
export async function refreshSession(): Promise<User | null> {
    try {
        const current = await readSessionCookieWithToken();
        if (!current) {
            await clearSessionCookies(); // also drops any legacy unsigned cookie
            return null;
        }
        return await renewSession(current.session, current.token);
    } catch (error) {
        console.error('Session refresh error:', error);
        return null;
    }
}

/**
 * Restore the session cookie from the signed token the client kept in
 * localStorage (iOS PWAs drop cookies). Only tokens this server signed are
 * accepted; the account is re-checked in Firestore before a new cookie is set.
 */
export async function restoreSession(sessionToken: string): Promise<User | null> {
    try {
        const session = verifySessionToken(sessionToken);
        if (!session) return null;
        return await renewSession(session, sessionToken);
    } catch (error) {
        console.error('Failed to restore session:', error);
        return null;
    }
}

/**
 * @deprecated Use restoreSession(user.sessionToken). Kept so older callers
 * compile; it no longer trusts the user data, only the signed token in it.
 */
export async function restoreCookieFromClient(user: User): Promise<boolean> {
    return !!(await restoreSession(user?.sessionToken ?? ''));
}

/**
 * Create a new user in Firestore. Owner-only; members and cooks are always
 * added to the caller's own household (a different `linkedUserId` is
 * rejected). Creating another owner account requires an app admin.
 */
export async function createUser(
    email: string,
    password: string,
    role: UserRole,
    phoneNumber: string,
    linkedUserId?: string // Optional: must be the caller's household if given
): Promise<{ success: boolean; userId?: string; error?: string }> {
    try {
        const access = await authorizeHousehold('createUser', undefined, ['user']);
        if (!access) return { success: false, error: 'Only the household owner can add people.' };

        if (role !== 'user' && role !== 'member' && role !== 'cook') {
            return { success: false, error: 'Invalid role' };
        }
        if (role === 'user' && !(await isAppAdmin())) {
            return { success: false, error: 'Only app admins can create owner accounts.' };
        }
        if (role !== 'user' && linkedUserId && linkedUserId !== access.householdId) {
            return { success: false, error: 'You can only add people to your own household.' };
        }

        const cleanEmail = typeof email === 'string' ? email.trim() : '';
        const cleanPhone = typeof phoneNumber === 'string' ? phoneNumber.trim() : '';
        const secret = typeof password === 'string' ? password : '';
        if (cleanEmail.length > 320 || cleanPhone.length > 32) {
            return { success: false, error: 'Invalid email or phone number' };
        }
        if (role === 'cook') {
            if (!cleanPhone) return { success: false, error: 'Phone number is required for cooks' };
            if (secret.length < 4 || secret.length > 64) return { success: false, error: 'PIN must be at least 4 characters' };
        } else {
            if (!cleanEmail) return { success: false, error: 'Email is required' };
            if (secret && secret.length < 6) return { success: false, error: 'Password must be at least 6 characters' };
        }

        // Determine target collection based on role
        const targetCollection = collectionForRole(role);

        // Check if user already exists in ANY collection (email must be unique globally, except for cooks using phone only constraint)
        const existsInUsers = cleanEmail ? await checkEmailExists(USERS_COLLECTION, cleanEmail) : false;
        const existsInMembers = cleanEmail ? await checkEmailExists(MEMBERS_COLLECTION, cleanEmail) : false;
        const existsInCooks = cleanEmail ? await checkEmailExists(COOKS_COLLECTION, cleanEmail) : false;

        if (existsInUsers || existsInMembers || existsInCooks) {
            return { success: false, error: 'User with this email already exists' };
        }

        // For cooks, phone number must be unique
        if (role === 'cook') {
            const q = query(collection(db, COOKS_COLLECTION), where('phoneNumber', '==', cleanPhone));
            const snap = await getDocs(q);
            if (!snap.empty) {
                return { success: false, error: 'Cook with this phone number already exists' };
            }
        }

        // Prepare User Data — only hashes of the password/PIN are stored.
        const userData: DocumentData = {
            email: cleanEmail || `${cleanPhone}@cook.local`, // Fallback for cooks without email
            role,
            phoneNumber: cleanPhone || process.env.NEXT_PUBLIC_HOUSE_OWNER_PHONE || '',
            createdAt: new Date(),
        };

        if (role === 'cook') {
            userData.pinHash = await hashSecret(secret);
        } else if (secret) {
            userData.passwordHash = await hashSecret(secret);
        }

        // Members/cooks always belong to the caller's household.
        if (role === 'member' || role === 'cook') {
            userData.linkedUserId = access.householdId;
        }

        // Create new user document in correct collection
        const docRef = await addDoc(collection(db, targetCollection), userData);
        if (role === 'member' || role === 'cook') {
            await recordHouseEvent('member_added', { uid: docRef.id, role, householdId: access.householdId }, access.actor);
        }

        // When a member or cook joins, rebalance cooking duties across the household.
        if (role === 'member' || role === 'cook') {
            try {
                await resetHouseholdResponsibilities(access.householdId);
            } catch (redistErr) {
                console.error('Failed to redistribute responsibilities after createUser:', redistErr);
            }
        }

        return { success: true, userId: docRef.id };
    } catch (error) {
        console.error('Error creating user:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to create user' };
    }
}

async function checkEmailExists(collectionName: string, email: string): Promise<boolean> {
    const q = query(collection(db, collectionName), where('email', '==', email));
    const snap = await getDocs(q);
    return !snap.empty;
}




/**
 * Get total count of members (users with role 'user' or 'member')
 * This represents the number of people to cook for.
 */
/**
 * Get total count of members (users + members)
 * If Caller is 'user' (Owner): Count Self (1) + Count of documents in 'members' linked to this user.
 * If Caller is 'member': Return count from their linked owner? Or just 1?
 * For now, assuming we want the TOTAL household count.
 */
export async function getMemberCount(): Promise<number> {
    try {
        const currentUser = await getCurrentUser();
        if (!currentUser) return 0;

        const ownerId = currentUser.householdId;

        // Count the owner (1)
        let count = 1;

        // Count all members linked to this owner
        const membersRef = collection(db, MEMBERS_COLLECTION);
        const q = query(membersRef, where('linkedUserId', '==', ownerId));
        const snapshot = await getCountFromServer(q);

        count += snapshot.data().count;

        return count;
    } catch (error) {
        console.error('Error fetching member count:', error);
        return 0;
    }
}

/** Name shown for a household member: their display name, else the email's local part, else their sign-in phone. */
function displayLabel(data: DocumentData): string {
    const name = typeof data.displayName === 'string' ? data.displayName.trim() : '';
    return name || String(data.email ?? '').split('@')[0] || (typeof data.loginPhone === 'string' ? formatPhone(data.loginPhone) : '');
}

/** Signs in with a password (so an owner can reset it), as opposed to Google or a PIN. */
const hasPassword = (data: DocumentData) => !!(data.passwordHash || data.password);

/**
 * Get all household members (Users + Members + Cooks)
 * Returns a list of potential assignees for responsibility
 */
export async function getAllHouseholdMembers(): Promise<HouseholdMember[]> {
    try {
        const currentUser = await getCurrentUser();
        if (!currentUser) return [];

        const householdId = currentUser.householdId || getHouseholdId(currentUser.role, currentUser.uid, currentUser.linkedUserId);
        const members: HouseholdMember[] = [];

        // Owner doc and linked members/cooks are independent reads — fetch them
        // in one parallel round trip.
        const linkedQuery = (collectionName: string) =>
            getDocs(query(collection(db, collectionName), where('linkedUserId', '==', householdId)));
        const [ownerDocSnap, memberSnap, cookSnap] = await Promise.all([
            getDoc(doc(db, USERS_COLLECTION, householdId)),
            linkedQuery(MEMBERS_COLLECTION),
            linkedQuery(COOKS_COLLECTION),
        ]);

        // 1. The owner (User collection)
        if (ownerDocSnap.exists()) {
            const data = ownerDocSnap.data();
            members.push({
                uid: ownerDocSnap.id,
                email: data.email ?? '',
                role: 'user',
                label: displayLabel(data),
                phoneNumber: data.phoneNumber
            });
        }

        // 2. Linked members, then cooks
        const addLinked = (snapshot: typeof memberSnap, role: string) => {
            snapshot.forEach((docSnap) => {
                const data = docSnap.data();
                if (data.email || data.loginPhone) {
                    members.push({
                        uid: docSnap.id,
                        email: data.email ?? '',
                        role: role,
                        label: displayLabel(data),
                        phoneNumber: data.phoneNumber,
                        ...(role === 'member' && hasPassword(data) ? { passwordLogin: true } : {}),
                    });
                }
            });
        };
        addLinked(memberSnap, 'member');
        addLinked(cookSnap, 'cook');

        return members;
    } catch (error) {
        console.error('Error fetching household members:', error);
        return [];
    }
}

/**
 * Remove a household member (or cook) from the current owner's household.
 * Only the owner (role 'user') may call this. Also clears any dangling
 * responsibility assignments so counts remain accurate.
 */
export async function removeHouseholdMember(
    memberUid: string,
    memberRole: 'member' | 'cook'
): Promise<{ success: boolean; error?: string }> {
    try {
        const currentUser = await getCurrentUser();
        if (!currentUser) return { success: false, error: 'Not authenticated.' };
        if (currentUser.role !== 'user') return { success: false, error: 'Only the household owner can remove members.' };
        if (memberUid === currentUser.uid) return { success: false, error: 'You cannot remove yourself.' };
        if (!isSafeDocId(memberUid) || (memberRole !== 'member' && memberRole !== 'cook')) {
            return { success: false, error: 'Member not found.' };
        }

        const collectionName = memberRole === 'member' ? MEMBERS_COLLECTION : COOKS_COLLECTION;
        const memberRef = doc(db, collectionName, memberUid);
        const memberSnap = await getDoc(memberRef);

        if (!memberSnap.exists()) return { success: false, error: 'Member not found.' };
        if (memberSnap.data().linkedUserId !== currentUser.uid) {
            return { success: false, error: 'This member does not belong to your household.' };
        }

        await deleteDoc(memberRef);
        // Their phone number (and email) can sign up again.
        await releaseLoginClaims(memberUid, memberSnap.data());
        await clearMemberAssignments(currentUser.uid, memberUid);
        // Their meal corrections are theirs alone; they leave with them.
        if (memberRole === 'member') {
            await deleteFoodLog(currentUser.uid, memberUid).catch(err =>
                console.error('Error deleting a removed member\'s food log:', err));
        }
        await recordHouseEvent('member_removed', { uid: memberUid, role: memberRole, householdId: currentUser.uid }, actorFromUser(currentUser));

        return { success: true };
    } catch (error) {
        console.error('Error removing household member:', error);
        return { success: false, error: 'Failed to remove member.' };
    }
}

/**
 * The owner sets a new password for a member who forgot theirs. Returns a
 * one-time password to pass on; it is shown once and only its hash is kept.
 * The member can change it on their profile.
 */
export async function resetMemberPassword(memberUid: string): Promise<{ success: true; password: string } | { success: false; error: string }> {
    try {
        const access = await authorizeHousehold('resetMemberPassword', undefined, ['user']);
        if (!access) return { success: false, error: 'Only the household owner can reset passwords.' };
        if (!isSafeDocId(memberUid)) return { success: false, error: 'Member not found.' };
        const memberRef = doc(db, MEMBERS_COLLECTION, memberUid);
        const memberSnap = await getDoc(memberRef);
        if (!memberSnap.exists() || memberSnap.data().linkedUserId !== access.householdId) {
            return { success: false, error: 'Member not found.' };
        }
        if (!hasPassword(memberSnap.data())) {
            return { success: false, error: 'This person signs in with Google, so there is no password to reset.' };
        }
        const password = temporaryPassword();
        await updateDoc(memberRef, {
            passwordHash: await hashSecret(password),
            password: deleteField(),
            authFailures: deleteField(),
            authLockedUntil: deleteField(),
            passwordResetAt: new Date(),
            passwordResetBy: access.actor.uid,
        });
        return { success: true, password };
    } catch (error) {
        console.error('Error resetting member password:', error);
        return { success: false, error: 'Could not reset the password. Please try again.' };
    }
}

/** Change your own password (owners and members who sign in with one). */
export async function changeMyPassword(current: string, next: string): Promise<{ success: true } | { success: false; error: 'wrong' | 'weak' | 'failed' }> {
    try {
        const user = await getCurrentUser();
        if (!user || user.role === 'cook') return { success: false, error: 'failed' };
        if (!isAcceptablePassword(next)) return { success: false, error: 'weak' };
        if (typeof current !== 'string' || !current || current.length > 1024) return { success: false, error: 'wrong' };
        const snap = await getDoc(doc(db, collectionForRole(user.role), user.uid));
        if (!snap.exists() || !hasPassword(snap.data())) return { success: false, error: 'failed' };
        if (!(await checkCredential(snap, current, 'password'))) return { success: false, error: 'wrong' };
        await updateDoc(snap.ref, { passwordHash: await hashSecret(next), password: deleteField(), passwordChangedAt: new Date() });
        return { success: true };
    } catch (error) {
        console.error('Error changing password:', error);
        return { success: false, error: 'failed' };
    }
}

/**
 * Get the household team's chosen diet category. The household is the
 * caller's own; a different `householdId` is rejected.
 */
export async function getHouseholdDietCategory(householdId?: string): Promise<string | null> {
    try {
        const access = await authorizeHousehold('getHouseholdDietCategory', householdId);
        if (!access) return null;
        const ownerDoc = await getDoc(doc(db, USERS_COLLECTION, access.householdId));
        if (ownerDoc.exists()) {
            return ownerDoc.data().dietCategory || null;
        }
        return null;
    } catch (error) {
        console.error('Error fetching diet category:', error);
        return null;
    }
}

/**
 * Change the household team's diet category (owner only, own household).
 * Completely replaces all generic menu template days with the new AI plan
 */
export async function changeDietCategory(householdId: string | undefined, newCategory: string): Promise<boolean> {
    try {
        const access = await authorizeHousehold('changeDietCategory', householdId, ['user']);
        if (!access) return false;
        const category = normalizeDietCategory(newCategory);
        if (!category) return false;
        householdId = access.householdId;
        newCategory = category;

        let plan: PlanDay[] = [];
        const categoryDocId = newCategory.toLowerCase().trim();
        const categoryTemplateRef = doc(db, 'category_templates', categoryDocId);
        const categoryTemplateSnap = await getDoc(categoryTemplateRef);

        if (categoryTemplateSnap.exists()) {
            plan = categoryTemplateSnap.data().plan as PlanDay[];
        } else {
            plan = await generate30DayPlan(newCategory);
            if (plan && plan.length > 0) {
                await setDoc(categoryTemplateRef, {
                    category: newCategory,
                    plan: plan,
                    created_at: serverTimestamp()
                });
            }
        }

        const isVegetarian = newCategory.toLowerCase() === 'vegan' || newCategory.toLowerCase() === 'vegetarian';
        const days = householdDaysFromPlan(plan, isVegetarian);
        if (days.length > 0) {
            const batch = writeBatch(db);
            const mealsCollectionName = `households/${householdId}/meals`;

            // The plan replaces the dishes; who cooks each day stays.
            const currentSnap = await getDocs(collection(db, mealsCollectionName));
            const currentDays = mergeDays(currentSnap.docs.map(d => ({ id: d.id, chefs: chefsOf(d.data()) })));

            for (const day of days) {
                const chefs = currentDays.get(day.id)?.chefs;
                batch.set(doc(db, mealsCollectionName, day.id), {
                    ...day,
                    ...(chefs ? { responsibility: chefs } : {}),
                    date: "unknown",
                    day_of_week: "Unknown",
                    created_at: serverTimestamp(),
                    updated_at: serverTimestamp(),
                });
            }

            // Update user document
            const userRef = doc(db, USERS_COLLECTION, householdId);
            batch.update(userRef, { dietCategory: newCategory });

            await batch.commit();
            return true;
        }
        return false;
    } catch(err) {
        console.error("Change diet error:", err);
        return false;
    }
}
