// The "Yes / No" of the data page. A file of its own, because it needs the words of a browser (checked with packages/paywall/screen).

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { questions } from '../packages/paywall/screen/twice.ts';

describe('a question before something that can’t be undone at once', () => {
  /** As much of a browser as it needs. */
  class Box {
    kids: (Box | string)[] = [];
    dataset: Record<string, string> = {};
    press: () => Promise<void> = async () => {};
    replaceChildren(...kids: (Box | string)[]) {
      this.kids = kids;
    }
    setAttribute() {}
    addEventListener() {}
    focus() {
      doc.activeElement = this;
    }
  }
  const doc = { activeElement: undefined as Box | undefined, createElement: () => new Box() };
  beforeEach(() => void vi.stubGlobal('document', doc));
  afterEach(() => void vi.unstubAllGlobals());
  const start = () => {
    doc.activeElement = undefined;
    const it = questions((text, work) => {
      const b = new Box();
      b.kids = [text];
      b.press = async () => void (await work());
      return b as unknown as HTMLElement;
    });
    const done: string[] = [];
    let work = async (key: string) => void done.push(key);
    const draw = (key = 'down') => it.twice(key, 'Take down', 'Sure?', () => work(key)) as unknown as Box;
    const words = (b: Box) => b.kids.map((k) => (k as Box).kids[0]);
    const press = (b: Box, n = 0) => (b.kids[n] as Box).press();
    return { ...it, draw, words, press, done, work: (f: typeof work) => (work = f) };
  };
  const ASKS = ['Sure?', 'Yes', 'No'];

  test('it stays open when the screen draws itself again, with the keyboard on “Yes”', async () => {
    const x = start();
    const old = x.draw();
    expect(x.words(old)).toEqual(['Take down']);
    await x.press(old);
    expect([x.words(old), doc.activeElement]).toEqual([ASKS, old.kids[1]]);
    const again = x.draw();
    await Promise.resolve();
    expect([x.words(again), doc.activeElement === again.kids[1]]).toEqual([ASKS, true]);
    await x.press(again, 1);
    expect([x.done, x.words(again), x.words(x.draw())]).toEqual([['down'], ['Take down'], ['Take down']]);
  });
  test('only the one that was asked, and not on another screen or after “No”', async () => {
    const x = start();
    await x.press(x.draw('delete/1'));
    expect(x.words(x.draw('delete/2'))).toEqual(['Take down']);
    doc.activeElement = new Box(); // somebody writes elsewhere: the keyboard stays there
    const writing = doc.activeElement;
    const again = x.draw('delete/1');
    await Promise.resolve();
    expect([x.words(again), doc.activeElement]).toEqual([ASKS, writing]);
    await x.press(again, 2);
    expect(x.words(x.draw('delete/1'))).toEqual(['Take down']);
    await x.press(x.draw());
    x.forget();
    expect([x.words(x.draw()), x.done]).toEqual([['Take down'], []]);
  });
  test('the work draws again itself: no question any more. It failed: the question stands', async () => {
    const x = start();
    let during: unknown;
    x.work(async () => {
      during = x.words(x.draw());
    });
    const a = x.draw();
    await x.press(a);
    await x.press(a, 1);
    expect(during).toEqual(['Take down']);
    x.work(async () => {
      throw new Error('no answer');
    });
    await x.press(a);
    await expect(x.press(a, 1)).rejects.toThrow('no answer');
    expect([x.words(a), x.words(x.draw())]).toEqual([ASKS, ASKS]);
  });
});
