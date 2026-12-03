import type { ReactNode } from 'react';
import type { DietPlanId } from '@/lib/dietPlans';
import { cn } from '@/lib/cn';

/**
 * A steel thali whose dishes follow the chosen plan. It is the one picture of
 * onboarding: large on the welcome screen, small on each plan card, and filling
 * up dish by dish while the household is set up. Decorative, so hidden from
 * screen readers.
 */

type Food = 'dal' | 'sabzi' | 'paneer' | 'raita' | 'chana' | 'salad' | 'sprouts' | 'soup' | 'fruit' | 'egg' | 'pasta' | 'coconut';
type Main = 'roti' | 'rice' | 'pizza';

const PLATES: Record<DietPlanId, { bowls: [Food, Food, Food, Food]; mains: Main[] }> = {
    Indian: { bowls: ['dal', 'sabzi', 'paneer', 'raita'], mains: ['roti', 'rice'] },
    Balanced: { bowls: ['dal', 'salad', 'sabzi', 'raita'], mains: ['roti', 'rice'] },
    Healthy: { bowls: ['sprouts', 'salad', 'soup', 'fruit'], mains: ['roti'] },
    'Protein-Heavy': { bowls: ['chana', 'egg', 'paneer', 'sprouts'], mains: ['roti'] },
    Vegan: { bowls: ['chana', 'sabzi', 'salad', 'coconut'], mains: ['rice', 'roti'] },
    Flexible: { bowls: ['pasta', 'salad', 'paneer', 'fruit'], mains: ['pizza', 'rice'] },
};

const BOWL_AT: [number, number][] = [[70.6, 133], [121.8, 76], [198.2, 76], [249.4, 133]];
const MAIN_AT: [number, number][] = [[117, 214], [212, 214]];

const dots = (points: [number, number][], r: number, fill: string) =>
    points.map(([x, y]) => <circle key={`${x},${y}`} cx={x} cy={y} r={r} fill={fill} />);
const leaves = (points: [number, number][], fill = '#4e7f3a') =>
    points.map(([x, y]) => <ellipse key={`${x},${y}`} cx={x} cy={y} rx="3.2" ry="1.7" transform={`rotate(${(x * 37 + y * 11) % 180} ${x} ${y})`} fill={fill} />);

const FOODS: Record<Food, { base: string; top: ReactNode }> = {
    dal: {
        base: '#e3a638',
        top: (
            <>
                <path d="M-17 5c6-9 14-11 21-6s12 2 14-5" fill="none" stroke="#f3cd79" strokeWidth="3.5" strokeLinecap="round" />
                <path d="M-6 13c4-1 7-3 9-7" fill="none" stroke="#b5352a" strokeWidth="3" strokeLinecap="round" />
                {leaves([[-9, -9], [10, 9], [3, -15], [-15, -2]])}
            </>
        ),
    },
    sabzi: {
        base: '#6f9b55',
        top: (
            <>
                {dots([[-11, -8], [5, -13], [13, 2], [-3, 4], [-14, 7], [5, 15]], 6, '#8fbc6c')}
                {dots([[-3, -4], [10, -6], [-9, 14]], 4.5, '#4d7a3d')}
                {dots([[-16, -1], [4, 6], [14, 12]], 3.6, '#e2893b')}
            </>
        ),
    },
    paneer: {
        base: '#d8702d',
        top: (
            <>
                {([[-14, -10, 12], [1, -15, -10], [6, 0, 24], [-11, 4, -18], [0, 12, 8]] as const).map(([x, y, a]) => (
                    <rect key={`${x},${y}`} x={x} y={y} width="11" height="9" rx="2" transform={`rotate(${a} ${x + 5} ${y + 4})`} fill="#fdf2dc" />
                ))}
                {leaves([[-16, 3], [15, -6], [12, 14], [-3, -3]])}
            </>
        ),
    },
    raita: {
        base: '#f8f5ec',
        top: (
            <>
                <path d="M-15 -4c6-7 13-7 18-2s9 4 12 0" fill="none" stroke="#e6dfcd" strokeWidth="3" strokeLinecap="round" />
                {dots([[-8, 9], [7, 12], [13, -4], [-2, -12]], 2.6, '#8db86f')}
                {dots([[3, 4], [-14, 5], [8, -13]], 2, '#c24a36')}
            </>
        ),
    },
    chana: { base: '#9f4d2a', top: <>{dots([[-13, -8], [0, -14], [12, -7], [-6, 1], [8, 5], [-14, 8], [0, 14], [15, 13]], 5.6, '#dca063')}{leaves([[4, -5], [-5, 9]])}</> },
    salad: {
        base: '#dce9c6',
        top: (
            <>
                {dots([[-10, -8], [10, 8]], 8, '#a9cf8c')}
                {dots([[-10, -8], [10, 8]], 5.4, '#e7f3da')}
                {dots([[10, -10], [-9, 11]], 7, '#d7503f')}
                <circle cx="0" cy="1" r="7" fill="none" stroke="#b78bb4" strokeWidth="2.4" />
            </>
        ),
    },
    sprouts: { base: '#d5e3ab', top: <>{leaves([[-13, -6], [-4, -13], [7, -11], [14, -2], [-8, 3], [3, -2], [10, 8], [-14, 10], [0, 12], [-3, -6]], '#8db053')}{dots([[5, 4], [-11, -12]], 2.8, '#d7503f')}</> },
    soup: { base: '#9fbf6c', top: <><path d="M-14 3c5-12 22-13 24-1s-14 12-16 4 8-9 11-4" fill="none" stroke="#e9f3d4" strokeWidth="3.4" strokeLinecap="round" />{leaves([[-12, -11], [13, 13]])}</> },
    fruit: {
        base: '#fbe9c9',
        top: (
            <>
                {dots([[-10, -9], [9, 10]], 7.5, '#eb9a3c')}
                {dots([[-10, -9], [9, 10]], 4, '#f8c27a')}
                {dots([[10, -8]], 7, '#c9443f')}
                {dots([[-9, 9]], 7.5, '#8fb94f')}
                {dots([[-9, 9]], 3, '#eef5d8')}
            </>
        ),
    },
    egg: {
        base: '#efe2cb',
        top: (
            <>
                {([[-9, -7, -24], [9, 2, 18], [-8, 13, 64]] as const).map(([x, y, a]) => (
                    <g key={`${x},${y}`} transform={`rotate(${a} ${x} ${y})`}>
                        <ellipse cx={x} cy={y} rx="11.5" ry="8.5" fill="#fffdf6" />
                        <circle cx={x} cy={y} r="5" fill="#efae2b" />
                    </g>
                ))}
            </>
        ),
    },
    pasta: {
        base: '#cf4f33',
        top: (
            <>
                <path d="M-17 -5c8-10 16 8 24-1s8 4 10 4M-18 6c8-9 15 7 23 0s9 2 13 1M-10 15c7-7 12 4 20-2M-9 -15c6-4 11 3 18 0" fill="none" stroke="#f5dba0" strokeWidth="3.4" strokeLinecap="round" />
                {leaves([[-3, -9], [11, 11], [-13, 1]])}
            </>
        ),
    },
    coconut: { base: '#f0d79a', top: <><path d="M-16 0c7-8 12 4 18-3s9-5 14 0" fill="none" stroke="#fff6dd" strokeWidth="3.4" strokeLinecap="round" />{dots([[-7, 11], [8, 10], [2, -14]], 3.6, '#d8702d')}{leaves([[-13, -9], [13, -11], [1, 4]])}</> },
};

const MAINS: Record<Main, ReactNode> = {
    roti: (
        <>
            <circle r="50" fill="#e8c186" />
            <circle r="50" fill="none" stroke="#d3a262" strokeWidth="2" />
            <path d="M-50 0A50 50 0 0 1 50 0Z" fill="#efcf9b" />
            {([[-20, -22, 6], [14, -28, 5], [27, -8, 4], [-30, 8, 4], [4, 20, 6], [-8, -6, 3.5], [24, 24, 4]] as const).map(([x, y, r]) => (
                <ellipse key={`${x},${y}`} cx={x} cy={y} rx={r} ry={r * 0.7} fill="#b87f43" opacity="0.65" />
            ))}
        </>
    ),
    rice: (
        <>
            <ellipse rx="48" ry="38" fill="#fbf9f1" />
            <ellipse rx="48" ry="38" fill="none" stroke="#e3dcc6" strokeWidth="2" />
            {([[-28, -8, 20], [-10, -20, 70], [12, -18, 10], [28, -4, 50], [-18, 8, 120], [2, -2, 40], [16, 12, 160], [-4, 20, 15], [-34, 10, 80], [34, 12, 100]] as const).map(([x, y, a]) => (
                <ellipse key={`${x},${y}`} cx={x} cy={y} rx="6" ry="2" transform={`rotate(${a} ${x} ${y})`} fill="#e8e1cb" />
            ))}
            {leaves([[-12, -8], [10, 4], [20, -14]])}
        </>
    ),
    pizza: (
        <>
            <path d="M-46 -34Q4 -56 50 -30L-2 52Z" fill="#f0bf55" strokeLinejoin="round" stroke="#f0bf55" strokeWidth="6" />
            <path d="M-46 -34Q4 -56 50 -30" fill="none" stroke="#cf8f47" strokeWidth="13" strokeLinecap="round" />
            {dots([[-12, -20], [18, -18], [2, 8]], 8, '#c9443f')}
            {leaves([[-2, -8], [8, -30], [-22, -26], [0, 28]])}
        </>
    ),
};

export default function Thali({
    plan,
    filled = 6,
    animate = false,
    className,
}: {
    plan: DietPlanId;
    /** How many dishes are on the plate so far (bowls first, then roti and rice). */
    filled?: number;
    /** Dishes pop in, one after the other, when the plate is first shown. */
    animate?: boolean;
    className?: string;
}) {
    const { bowls, mains } = PLATES[plan];
    const pop = (index: number) => ({
        className: animate ? 'animate-pop-in [animation-fill-mode:backwards]' : undefined,
        style: animate ? { animationDelay: `${index * 70}ms`, transformBox: 'fill-box' as const, transformOrigin: 'center' } : undefined,
    });

    return (
        <svg viewBox="0 0 320 320" className={cn('block', className)} aria-hidden="true" focusable="false">
            <ellipse cx="160" cy="172" rx="148" ry="144" fill="#14201c" opacity="0.16" />
            <circle cx="160" cy="160" r="152" fill="#c3ccc7" />
            <circle cx="160" cy="160" r="149" fill="#e8ecea" />
            <circle cx="160" cy="160" r="134" fill="#d3dad6" />
            <circle cx="160" cy="160" r="132" fill="#f4f6f5" />
            <path d="M48 92A132 132 0 0 1 120 34" fill="none" stroke="#ffffff" strokeWidth="5" strokeLinecap="round" opacity="0.9" />

            {bowls.map((food, i) => (
                <g key={`${plan}-b${i}`} transform={`translate(${BOWL_AT[i][0]} ${BOWL_AT[i][1]})`}>
                    <circle r="37" cy="2" fill="#14201c" opacity="0.1" />
                    <circle r="36" fill="#c3ccc7" />
                    <circle r="34" fill="#eef1ef" />
                    <circle r="30" fill="#dfe5e1" />
                    {i < filled && (
                        <g {...pop(i)}>
                            <circle r="28" fill={FOODS[food].base} />
                            {FOODS[food].top}
                        </g>
                    )}
                </g>
            ))}

            {mains.map((main, i) => bowls.length + i < filled && (
                <g key={`${plan}-m${i}`} transform={mains.length === 1 ? 'translate(160 216)' : `translate(${MAIN_AT[i][0]} ${MAIN_AT[i][1]})`}>
                    <g {...pop(bowls.length + i)}>{MAINS[main]}</g>
                </g>
            ))}

            {filled > 0 && (
                <g transform="translate(160 142)">
                    <g {...pop(6)}>
                        <path d="M-16 6A16 16 0 0 1 16 6Z" fill="#d9c544" />
                        <path d="M-12 5A12 12 0 0 1 12 5Z" fill="#f4ea9a" />
                        <path d="M0 5V-6M0 5L8-4M0 5L-8-4" stroke="#d9c544" strokeWidth="1.5" />
                    </g>
                </g>
            )}
        </svg>
    );
}
