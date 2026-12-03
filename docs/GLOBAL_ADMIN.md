# Global admin, house admin and roles

How platform administration is separated from household administration, what is tracked, and where it lives.

## Roles

| Role | Who | Where they manage things | Can see |
| --- | --- | --- | --- |
| **Global admin** | Accounts in `ADMIN_EMAILS`, signed in with Google (never a cook) | `/global-admin` (account menu → Global admin) | Every household and person, usage, audit log, platform settings |
| **House admin** | The household owner (role `user`; household ID = their uid) | **Admin** tab (`/admin`) | Their own household only |
| **Member** | Joined with the house code and PIN, or added by the owner | Today, My Plates, Groceries, Profile | Their own household |
| **Cook** | Phone + PIN, added by the owner | Today, My Plates, Pantry, Profile | Their own household |

Global admin is a separate capability, not a role. A global admin is also the owner or a member of their own household, and keeps that household's tabs.

### Where each role is enforced

| Layer | Global admin | House admin |
| --- | --- | --- |
| Route | `src/app/global-admin/layout.tsx`: signed-in non-admins get a 404 | `src/app/admin/layout.tsx`: members and cooks are redirected home |
| Server actions / API | Every action in `src/lib/globalAdmin.ts` calls `authorizeAppAdmin` first | `authorizeHousehold(..., ['user'])` and the session's household ID (existing) |
| Data | Admin reads use field masks: password and PIN hashes and calendar tokens are never loaded | Household reads use the session's household ID, never one sent by the browser |
| Navigation | Account menu link, shown only when `user.appAdmin` (display only) | Admin tab only for `role === 'user'` |

Hiding a link is never the protection. A captured global admin action replayed with another role's cookie returns "Only global admins can do this." (see Testing).

## Navigation

Bottom tabs on phones, and the same destinations in the desktop header:

| Role | Tabs |
| --- | --- |
| Owner | Today · My Plates · Groceries · Profile · Admin |
| Member | Today · My Plates · Groceries · Profile |
| Cook | Today · My Plates · Pantry · Profile |

All of these were already about the person's own household, so none were removed. The platform tools sat *inside* the owner's **Admin** tab. They moved to Global admin:

| Moved from house Admin to Global admin → Settings | Why |
| --- | --- |
| Maintenance: update template dates, copy the daily menu, hash stored credentials | Changes the menu templates shared by every household, and every account |
| Database (JSON) editor | Edits shared collections and `users` |
| Default grocery catalogue | Every household's starting catalogue |
| "Owner" in Add people | Creating another household is a platform action, now **Households → Add household** |
| The note "limited to app admins" shown to every owner | Platform detail that owners don't need |

What stays in the house **Admin** tab: Add people (member or cook), Assign duties, Grocery settings, Milkbasket. Global admin is reached from the account menu rather than a sixth tab, because it is used rarely and five tabs is the comfortable maximum on a phone.

## Global admin (`/global-admin`)

| Tab | What it shows | Built on |
| --- | --- | --- |
| **Overview** | Households (active/inactive in 30 days), people by role, online now, DAU/WAU/MAU, sign-ins and failures today, Milkbasket approvals waiting, suspended and locked accounts, alerts, trends, recent registrations | Accounts, tracking, `purchase_requests`, Milkbasket login status |
| **Households** | Search, filter (status, activity), sort, pages; household detail: owner, people, house code (never the PIN), diet plan, Milkbasket, activity timeline; **Suspend/Reactivate** (reason required, not your own household); **Add household** for a Google email | `users`, `members`, `cooks`, household notifications, `activity_events`, audit |
| **People** | Search (name, email, user ID), filters (household, role, account status, engagement, last sign-in), sort, pages, CSV export; person detail: profile, sign-ins, sessions (7/30 days, lifetime), last and average length, time in app, devices, session history, activity timeline; **Suspend/Reactivate**, **Unlock** after wrong PINs | Same, plus `user_activity`, `user_sessions` |
| **Sessions** | Sessions, unique people, online now, today/week/month, average and median length, new vs returning, not signed in for 7/30/90 days, sign-ins by method, failures by reason, devices/browsers/OS, sessions per day, session list | `user_sessions`, `activity_events`, `platform_auth_stats` |
| **Analytics** | DAU/WAU/MAU, DAU/MAU, weekly retention, new vs returning, active people, sessions, total households, new registrations, engagement distribution, most and least active households, most active people, inactive and dormant accounts, time in app | Same |
| **Audit log** | Every admin change and every look at personal details: who, what, target, when, reason, fields before → after | `admin_audit` |
| **Settings** | Platform health checks (configuration, never values), data retention, engagement thresholds, platform announcement, maintenance tools, grocery catalogue, database editor | `platform/settings`, environment |

Each chart, list and table has a loading skeleton, an empty state and an error state with Try again. Date filters are Today, 7, 30 and 90 days, or a custom range, using the reader's own days. Every destructive action asks for confirmation.

### Not built, and why

| Asked for | Status |
| --- | --- |
| Approving or rejecting household registrations | There is no approval step: owners create their household at onboarding. Global admins can suspend a household instead. An approval queue would need a `pending` household state and a change to onboarding. |
| Subscriptions and payments | The app has no billing. |
| Changing someone's role | Roles are structural: the owner *is* the household (its ID is their uid), and members and cooks are separate collections. Moving someone between roles would mean moving their data and household links. Owners add people as members or cooks, and global admins can suspend. |
| Platform-wide feature flags | Features are configured by environment (`MB_HOUSEHOLD_IDS`, `GOOGLE_OAUTH_CLIENT_ID`, …). Settings shows what is configured. |
| Login history before this release | Nothing recorded sign-ins or visits before. Tracking starts with this release and the dashboard says so. |

## Tracking

| What | How |
| --- | --- |
| **Sign-in** | A real authentication (Google, cook PIN). Recorded in `startSession`, `createNewHousehold` and `joinHousehold`. Renewing or restoring the session cookie is **not** a sign-in. |
| **Failed sign-in** | Daily counters by method and reason (`platform_auth_stats/{UTC day}`). An event on the person's timeline when the account is known (wrong PIN, suspended). Nothing typed is stored. The login page reports Google popup problems (closed, blocked, …) the same way. |
| **Session (visit)** | Starts when the app is opened or right after a sign-in. It ends at sign-out, or after 30 minutes without a heartbeat (closed at its last heartbeat). The browser sends a heartbeat every 3 minutes while the app is visible, and the server writes at most once a minute. Length is accurate to about one heartbeat. |
| **Online now** | A heartbeat in the last 5 minutes. Having a session record does not count. |
| **Time in app** | The sum of heartbeat gaps, each capped at 4.5 minutes, so hidden tabs aren't counted. Approximate. |
| **Device** | Device type, browser and OS names only. The raw user agent, IP address, tokens and cookies are never stored. |
| **Engagement** | Active days in the last 30: *highly active* (12+), *active* (4+), *occasional* (1+). Then *inactive* after 30 days without activity and *dormant* after 90. *No activity yet* means nothing has been recorded. The thresholds are editable in Settings. Engagement is separate from account status. |
| **Retention** | Sessions, events and daily counters for 180 days; the audit log for a year. A daily clean-up runs after the Overview loads. |

The heartbeat is a route handler (`POST /api/activity`, same-origin only), not a server action. Server actions run one at a time through the router, and a heartbeat sent right after sign-in cancelled the navigation to the home page. This was caught in testing.

### Suspension

`accountStatus` (on the person) and `houseStatus` (on the owner's `users` document) are checked:
- at sign-in (Google and PIN), with a clear message;
- at every session renewal (`loadAccount`);
- at every heartbeat.

A suspended person or household is signed out within about 3 minutes and can't sign back in. Data is kept. Global admins can't be suspended from the dashboard, because they are set in `ADMIN_EMAILS`. You can't suspend yourself or your own household.

## Firestore (all server-only; `firestore.rules` denies the browser)

| Collection | Contents |
| --- | --- |
| `user_sessions/{id}` | uid, household, role, `startedAt`, `lastSeenAt`, `endedAt`, `endReason` (logout / timeout / signed_in_again), `durationSec`, `startedWithLogin`, method, device |
| `user_activity/{uid}` | `loginCount`, `lastLoginAt`, `lastLoginMethod`, `visitCount`, `lastActiveAt`, `firstSeenAt`, `totalActiveSec`, `lastVisitDurationSec`, `lastDevice`, `googleVerified` |
| `activity_events/{id}` | login, logout, login_failed, house_created, house_joined, member_added, member_removed |
| `revoked_sessions/{hash}` | signed-out sessions: uid, `signedInAt`, `at` (removed after 180 days) |
| `platform_auth_stats/{YYYY-MM-DD}` | `ok_<method>`, `fail_<method>_<reason>` counters (UTC days) |
| `admin_audit/{id}` | `at`, actor, action, target, before/after (non-secret fields only), note |
| `platform/settings` | engagement thresholds, announcement |
| `platform/tracking`, `platform/maintenance` | when tracking started, last clean-up |
| `users/{uid}` (owners) | new: `houseStatus`, `houseStatusReason`, `houseStatusChangedAt/By`; `accountStatus…` |
| `members/{uid}`, `cooks/{uid}` | new: `accountStatus`, `accountStatusReason`, `accountStatusChangedAt/By` |

No new indexes are needed: every query is a single-field range or equality.

## Scale and remaining work

- **List size.** Lists and analytics are computed in memory from the account collections, `user_activity`, and visits in the selected range. That is fine for thousands of people. Beyond that, keep daily aggregates (a `platform_daily/{day}` document written by the heartbeat, or a scheduled job) and paginate the account queries with cursors.
- **Announcement delay.** The announcement and thresholds are cached for a minute per server instance, so changes reach everyone within about a minute.
- **Household activity depth.** Household notifications keep their latest 50, so a household's older menu and grocery activity isn't available. Sign-ins and membership events are kept for 180 days.
- **Database editor.** The JSON editor still lists one specific household's meal collection by ID (pre-existing).
- **Pre-existing lint.** `src/lib/firestore.ts` has `no-explicit-any` errors, unchanged here.
- **Possible next steps:** an approval step for new households; a "sign out everywhere" for a person (the session token would carry a version checked at renewal); e-mail or push alerts for critical health checks; daily aggregates when the platform grows.
