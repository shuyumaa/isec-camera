// What protect.js decides, without a page. Unit-tested in Node.
const TOOLS = new Set(['KeyI', 'KeyJ', 'KeyC', 'KeyK', 'KeyE']);   // Chrome, Edge, Firefox, Safari

/** Keys that open the developer tools, the page's source, a print or a save dialog. */
export function blocked({ code, ctrlKey, shiftKey, altKey, metaKey }) {
  if (code === 'F12' || code === 'PrintScreen') return true;
  if ((ctrlKey && shiftKey || metaKey && altKey) && TOOLS.has(code)) return true;
  return (ctrlKey || metaKey) && (code === 'KeyU' || code === 'KeyS' || code === 'KeyP');
}
/** Print Screen, or the two keys that Win+Shift+S and Cmd+Shift+3 to 5 start with. */
export const screenshotting = ({ code, shiftKey, metaKey }) => code === 'PrintScreen' || (metaKey && shiftKey);

const EVERY_MS = 2000, STOPPED_MS = 1000, QUICK_MS = 200, LOST_MS = 10_000;
/**
 * Notices open developer tools. `ask()` makes a worker say 'before', run a `debugger` line and say 'after'; both go to `hear`. Only open
 * tools stop it in between. `renew()` replaces a stopped worker, and the new one has to stop too, so that a computer that is slow for a
 * moment isn't taken for someone snooping. `open`: they were when the page loaded.
 */
export function createWatchdog({ ask, renew, onChange, open = false, later = setTimeout }) {
  let run = 0, stops = 0, answers = 0, quick = false;
  function round(ms) {
    const mine = ++run;
    later(() => {
      if (mine !== run) return;
      ask();
      later(() => { if (mine === run) { renew(); round(0); } }, LOST_MS);   // it never even started
    }, ms);
  }
  return {
    start: () => round(0),
    hear(what) {
      const mine = run;
      if (what === 'before') {
        quick = true;
        later(() => { if (mine === run) quick = false; }, QUICK_MS);
        later(() => {
          if (mine !== run) return;
          answers = 0; renew();
          if (++stops > 1 && !open) onChange(open = true);
          round(open ? 500 : 0);
        }, STOPPED_MS);
        return;
      }
      stops = 0;
      answers = quick ? answers + 1 : 0;   // a click on "resume" takes longer
      if (open && answers > 1) onChange(open = false);
      round(open ? 200 : EVERY_MS);
    },
  };
}
