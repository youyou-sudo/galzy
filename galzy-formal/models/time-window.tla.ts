// Abstract model of libs/time-window.ts getWeekStart L10-20 + getEffectiveWeekStart L26-33,
// as used by BOTH writers (stats.ts:68 getWeekKey) and readers (views/service.ts:142,292 window_start >= key).
// Weekdays encoded 0=Sun..6=Sat (JS getDay). Effective Monday offset (days back to window Monday):
// Mon(1)-> prev week (7 days before this Monday), Tue..Sat -> own Monday, Sun -> own Monday (6 back).
type Day = 0 | 1 | 2 | 3 | 4 | 5 | 6;
let bumpDay: Day = 0;
let bumpWindowOffset: number = 0; // window Monday relative to this week's Monday: 0 or -7
let nextDayWindowOffset: number = 0;
const effOffset = (d: Day): number => d === 1 ? -7 : 0;
export const bumpOn = (d: Day) => { bumpDay = d; bumpWindowOffset = effOffset(d); nextDayWindowOffset = effOffset(d === 6 ? 0 : ((d + 1) as Day)); };
export const bumpCountedNextDay = () => bumpWindowOffset !== -7 || nextDayWindowOffset <= bumpWindowOffset;
export const bumpWindowIsOwnOrPrevMonday = () => bumpWindowOffset === 0 || bumpWindowOffset === -7;
