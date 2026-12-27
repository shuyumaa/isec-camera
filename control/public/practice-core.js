// Who has trouble in a practice, and when. No DOM: unit-tested in Node.
const between = (lo, hi) => (lo + Math.random() * (hi - lo)) * 1000;

/** Somebody's camera drops out or slows down every now and then, two at most. Gives what changed: `what` is '' once it's over. */
export function createTrouble(everybody) {
  const until = new Map();
  let due = -1, last = '';
  return now => {
    const changed = [];
    for (const [who, end] of until) if (now >= end) { until.delete(who); changed.push({ who, what: '' }); }
    if (due < 0) due = now + between(5, 15);
    if (now < due || until.size > 1) return changed;
    due = now + between(15, 40);
    const well = everybody.filter(who => !until.has(who) && who !== last && !changed.some(c => c.who === who));
    if (!well.length) return changed;
    last = well[Math.floor(Math.random() * well.length)];
    until.set(last, now + between(8, 25));
    return [...changed, { who: last, what: Math.random() < .5 ? 'off' : 'slow' }];
  };
}
