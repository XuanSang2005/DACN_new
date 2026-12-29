import { describe, expect, it } from 'vitest';
import { closeBox, invalidText, NOTHING, readGiven, recordIn, take } from './given';

describe('readGiven', () => {
  it('reads JSON text as its value', () => {
    expect(readGiven('{"title":"Clinic"}', 'Pasted JSON')).toEqual({ ok: true, value: { title: 'Clinic' } });
  });

  it('keeps the origin of text that is not JSON, so the label and the error name the same input', () => {
    const given = readGiven('{"title":', 'bad.json');
    expect(given.ok).toBe(false);
    if (given.ok) return;
    expect(given.invalid.origin).toBe('bad.json');
    expect(invalidText(given.invalid)).toMatch(/^bad\.json: not valid JSON \(.+\)\.$/);
  });
});

describe('taking an input', () => {
  const first = take(NOTHING, '{"title":"City library"}', 'Pasted JSON');

  it('suggests a name from its title', () => {
    expect(first).toMatchObject({ given: { text: '{"title":"City library"}', origin: 'Pasted JSON' }, name: 'city-library' });
    expect(take(NOTHING, '{}', 'x.json').name).toBe('untitled');
    expect(take(NOTHING, '{"title":"図書館"}', 'x.json').name).toBe('new-case');
  });

  it('follows the title while the name is the suggested one, and keeps a name the user typed', () => {
    expect(take(first, '{"title":"Town library"}', 'Form').name).toBe('town-library');
    expect(take({ ...first, name: 'my-library' }, '{"title":"Town library"}', 'Form').name).toBe('my-library');
    // Another case was looked at in between: the name belonged to the input that is gone.
    expect(take({ ...first, given: null }, '{"title":"Town library"}', 'Form').name).toBe('town-library');
  });

  it('keeps the name while the text is not JSON', () => {
    expect(take(first, '{"title":', 'Pasted JSON').name).toBe('city-library');
    expect(take(take(first, '{"title":', 'Pasted JSON'), '{"title":"Town library"}', 'Pasted JSON').name).toBe('city-library');
  });

  it('forgets what was recorded for the input before it', () => {
    expect(take({ ...first, recorded: ['growth'] }, '{"title":"City library"}', 'Pasted JSON').recorded).toEqual([]);
  });
});

describe('recording what an input leaves out', () => {
  it('changes the text of the input, and the paste box when it is open, and says what was recorded', () => {
    const draft = take(NOTHING, '{"title":"City library"}', 'Pasted JSON');
    const text = '{\n  "title": "City library",\n  "constraints": []\n}';
    const input = { title: 'City library', constraints: [] };
    expect(recordIn(draft, input, ['constraints'])).toEqual({ ...draft, given: { text, origin: 'Pasted JSON' }, recorded: ['constraints'] });
    expect(recordIn({ ...draft, paste: '{"title":"City library"}' }, input, ['constraints']).paste).toBe(text);
    expect(recordIn(NOTHING, input, ['constraints'])).toBe(NOTHING);
  });
});

describe('the paste box', () => {
  const text = '{"title":"City library"}';
  const pasted = take({ ...NOTHING, paste: text }, text, 'Pasted JSON');

  it('stays open with the text that was checked, and closes once that text passed', () => {
    expect(pasted.paste).toBe(text);
    expect(closeBox(pasted, text).paste).toBeNull();
  });

  it('never loses what was typed into it since', () => {
    const typed = { ...pasted, paste: '{"title":"Town library"}' };
    expect(closeBox(typed, text)).toBe(typed);
    expect(recordIn(typed, { title: 'City library', constraints: [] }, ['constraints']).paste).toBe(typed.paste);
    expect(take(typed, '{"title":"x"}', 'x.json').paste).toBe(typed.paste);
  });

  it('closes when a file or the form takes the place of the text in it', () => {
    expect(take(pasted, '{"title":"City library","actors":[]}', 'Pasted JSON, edited in the form').paste).toBeNull();
    // The same text again, or a correction typed into the box, is still in it.
    expect(take(pasted, text, 'Pasted JSON').paste).toBe(text);
    expect(take({ ...pasted, paste: '{"title":"Town library"}' }, '{"title":"Town library"}', 'Pasted JSON').paste).toBe('{"title":"Town library"}');
  });
});
