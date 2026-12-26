// For what can't be undone at once: the first press asks, the second does it.
import { fill, h } from './h.ts';

type Button = (text: string, work: () => unknown, kind?: string) => HTMLElement;
/**
 * The screen draws parts of itself again by itself, for example every few seconds while a page goes live. An open question must outlive that:
 * whoever thinks for a moment before "Yes" would otherwise press into nothing.
 */
export function questions(button: Button) {
  let open: string | undefined;
  return {
    /** `key` says what is asked about: the same one after drawing again, another one for another thing. */
    twice(key: string, text: string, sure: string, work: () => unknown, kind = 'btn'): HTMLElement {
      const box = h('span', { class: 'row' });
      const first = () => fill(box, button(text, second, kind));
      const asking = () => {
        const doIt = async () => {
          open = undefined; // first, because the work itself may draw again
          try {
            await work();
          } catch (error) {
            open = key;
            throw error;
          }
          first();
        };
        const no = () => {
          open = undefined;
          first();
        };
        const yes = button('Yes', doIt, 'btn');
        yes.dataset.yes = key;
        fill(box, h('span', { class: 'soft' }, sure), yes, button('No', no, 'btn'));
        return yes;
      };
      const second = () => {
        open = key;
        asking().focus();
      };
      if (open !== key) first();
      else {
        const had = (document.activeElement as HTMLElement | null)?.dataset?.yes === key;
        const yes = asking();
        if (had) queueMicrotask(() => yes.focus()); // when it stands on the screen
      }
      return box;
    },
    /** Another screen: nothing is being asked there. */
    forget() {
      open = undefined;
    },
  };
}
