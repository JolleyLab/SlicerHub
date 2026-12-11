// A press starts on pointerdown; it can end without a pointerup (context menu, drag).
const PRESS_EVENTS = ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'dragend'];
/** Ahead of the page's own handlers. An object, not `true`: Node's EventTarget (in tests) only matches it on removal. */
const CAPTURE = { capture: true };

/**
 * Whether a pointer press is under way anywhere on the page, for search lists that sit in the page
 * flow (person-finder, subject-finder). Closing such a list moves whatever is below it; pressing a
 * button there blurs the input on press, so closing at once would move the button before the
 * release and swallow the click. `afterPress` waits for the press to end instead.
 * Call start() when the element is connected and stop() when it's disconnected.
 */
export function createPressTracker() {
    let pressing = false;
    const track = (event) => { pressing = event.type === 'pointerdown'; };
    return {
        start() { for (const type of PRESS_EVENTS) window.addEventListener(type, track, CAPTURE); },
        stop() { for (const type of PRESS_EVENTS) window.removeEventListener(type, track, CAPTURE); },
        /** Run `fn` now, or once the press under way ends. */
        afterPress(fn) {
            if (!pressing) return fn();
            const done = () => {
                window.removeEventListener('pointerup', done, CAPTURE);
                window.removeEventListener('pointercancel', done, CAPTURE);
                fn();
            };
            window.addEventListener('pointerup', done, CAPTURE);
            window.addEventListener('pointercancel', done, CAPTURE);
        },
    };
}
