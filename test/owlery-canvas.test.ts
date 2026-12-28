import { letterRow } from '../shared/letter-rows.ts';
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import type {
  Letter,
  PositionedStamp,
  PositionedText,
} from '../client/src/api.ts';
import {
  LayeredLetter,
  VoiceBlock,
  VoiceToolControls,
  canvasArrowDelta,
  canvasLayer,
  composePayload,
  createPositionedTextBox,
  inkGroupBounds,
  inkHandlePlacement,
  moveInkGroup,
  movePositionedObject,
  placePositionedStamp,
  positionedPixels,
  positionedTextReadingOrder,
  positionedTextAcceptsGrowth,
  positionedTextBodyText,
  renderedObjectExtent,
  dragBounds,
  canvasKeyDelta,
  removePositionedStamp,
  shouldPutDownCarriedStamp,
  toggleCarriedStamp,
} from '../client/src/screens/Owlery.tsx';

const glyphs = ['★', '❤', '✿', '☀', '♕', '✦'] as const;

function positionedStamp(index: number): PositionedStamp {
  return {
    id: `stamp_${index}`,
    type: 'stamp',
    x: index * 10,
    y: index * 20,
    g: glyphs[index % glyphs.length],
  };
}

describe('owlery carried stamps', () => {
  test('a tray glyph is held until the same glyph is tapped again', () => {
    expect(toggleCarriedStamp(null, '★', 0)).toBe('★');
    expect(toggleCarriedStamp('★', '★', 0)).toBeNull();
    expect(toggleCarriedStamp('★', '❤', 0)).toBe('❤');
  });

  test('a held stamp lands at its normalized point and the eleventh is refused', () => {
    const placed = placePositionedStamp([], '✿', [375, 625], 'stamp_new');
    expect(placed).toEqual([
      { id: 'stamp_new', type: 'stamp', x: 375, y: 625, g: '✿', rotation: 7 },
    ]);

    const full = Array.from({ length: 10 }, (_, index) => positionedStamp(index));
    expect(placePositionedStamp(full, '★', [500, 500], 'stamp_11')).toBe(full);
    expect(toggleCarriedStamp(null, '★', full.length)).toBeNull();
  });

  test('a positioned stamp is removable without disturbing its neighbours', () => {
    const stamps = [positionedStamp(0), positionedStamp(1), positionedStamp(2)];
    expect(removePositionedStamp(stamps, 'stamp_1')).toEqual([
      positionedStamp(0),
      positionedStamp(2),
    ]);
  });

  test('only the parchment and glyph buttons keep a carried stamp in hand', () => {
    expect(shouldPutDownCarriedStamp(true, false)).toBe(false);
    expect(shouldPutDownCarriedStamp(false, true)).toBe(false);
    expect(shouldPutDownCarriedStamp(false, false)).toBe(true);
  });

  test('new stamps serialize additively while the legacy stamp payload remains valid', () => {
    const positioned = positionedStamp(0);
    expect(composePayload('leo', 'hello', [], [], null, [positioned])).toEqual({
      audience: 'leo',
      body_text: 'hello',
      objects_json: JSON.stringify({ objects: [positioned] }),
    });
    expect(composePayload('leo', 'hello', [], [{ g: '★', slot: 2 }], null)).toEqual({
      audience: 'leo',
      body_text: 'hello',
      stamps_json: JSON.stringify({ placed: [{ g: '★', slot: 2 }] }),
    });
  });

  test('the composer exposes carry, cancel, placement, and legacy-slot hooks', () => {
    const source = readFileSync('client/src/screens/Owlery.tsx', 'utf8');
    const main = readFileSync('client/src/main.tsx', 'utf8');
    const appCss = readFileSync('client/src/app.css', 'utf8');
    const canvasCss = readFileSync('client/src/owlery-canvas.css', 'utf8');

    expect(source).toContain('aria-pressed={carriedStamp === glyph}');
    expect(source).toContain(
      "document.addEventListener('pointerdown', putDownCarriedStampOutsideParchment, true)",
    );
    expect(source).toContain("target.closest('.ow-chip')");
    expect(source).toContain('placePositionedStamp(current, glyph, point, id)');
    expect(source).toContain('onKeyDown={keyCarriedStamp}');
    expect(source).toContain("tabIndex={carriedStamp && !draftLocked ? 0 : -1}");
    expect(source).toContain('disabled={draftLocked || stamps.length >= 10}');
    expect(source).toContain('ow-positioned-stamp');
    expect(source).toContain('ow-slot-${stamp.slot}');
    expect(appCss).toContain('.ow-slot-0');
    expect(appCss).toContain('.ow-slot-3');
    expect(main).toContain("import './owlery-canvas.css';");
    expect(canvasCss).toContain(".ow-chip[aria-pressed='true']");
    expect(canvasCss).toContain('.ow-stamp-ghost');
    expect(canvasCss).toContain('color: var(--on-bg);');
  });
});

describe('owlery positioned text boxes', () => {
  function textBox(
    id: string,
    text: string,
    x: number,
    y: number,
  ): PositionedText {
    return { id, type: 'text', x, y, text };
  }

  test('a tap on empty parchment creates one focused-ready generous box', () => {
    const created = createPositionedTextBox([], [500, 80], 'text_first');
    expect(created).toEqual([textBox('text_first', '', 500, 80)]);
    expect(createPositionedTextBox(created, [700, 200], 'text_second')).toEqual([
      ...created,
      textBox('text_second', '', 650, 200),
    ]);

    const full = Array.from({ length: 8 }, (_, index) =>
      textBox(`text_${index}`, 'words', 500, index * 80),
    );
    expect(createPositionedTextBox(full, [500, 500], 'text_nine')).toBe(full);
  });

  test('reading order is top-to-bottom, left-to-right, then id', () => {
    const boxes = [
      textBox('b', 'same B', 500, 300),
      textBox('bottom', 'bottom', 100, 900),
      textBox('a', '  same A  ', 500, 300),
      textBox('left', 'left', 100, 300),
      textBox('top', 'top', 900, 20),
      textBox('empty', '   ', 10, 0),
    ];
    expect(positionedTextBodyText(boxes)).toBe(
      'top\n\nleft\n\nsame A\n\nsame B\n\nbottom',
    );
  });

  test('growth is bounded by the box text cap and the whole parchment', () => {
    expect(positionedTextAcceptsGrowth('x'.repeat(2_000), 80, 160, 240)).toBe(true);
    expect(positionedTextAcceptsGrowth('x'.repeat(2_001), 80, 160, 240)).toBe(false);
    expect(positionedTextAcceptsGrowth('words', 80, 161, 240)).toBe(false);
    expect(positionedTextAcceptsGrowth('words', -1, 20, 240)).toBe(false);
  });

  test('two boxes and a plain one-box letter serialize additively with durable body text', () => {
    const lower = textBox('lower', 'second', 100, 500);
    const upper = textBox('upper', 'first', 800, 100);
    expect(composePayload('leo', '', [], [], null, [lower, upper])).toEqual({
      audience: 'leo',
      body_text: 'first\n\nsecond',
      objects_json: JSON.stringify({ objects: [lower, upper] }),
    });

    const plain = textBox('plain', 'just type', 500, 80);
    expect(composePayload('leo', '', [], [], null, [plain])).toEqual({
      audience: 'leo',
      body_text: 'just type',
      objects_json: JSON.stringify({ objects: [plain] }),
    });
  });

  test('the composer wires empty-space creation, autofocus, growth refusal, and new styles', () => {
    const source = readFileSync('client/src/screens/Owlery.tsx', 'utf8');
    const canvasCss = readFileSync('client/src/owlery-canvas.css', 'utf8');

    expect(source).toContain('onPointerDown={handleParchmentPointerDown}');
    expect(source).toContain('event.target !== event.currentTarget');
    expect(source).toContain('autoFocus={focusedTextBoxId === box.id}');
    expect(source).toContain('positionedTextAcceptsGrowth(');
    expect(source).toContain('setNotice(\'This letter is full. Send it, or take something off first.\')');
    expect(source).not.toContain('className="ow-letter-text"');
    expect(canvasCss).toContain('.ow-positioned-text');
    expect(canvasCss).toContain('width: 70%;');
  });
});

describe('words sit on the ruled paper', () => {
  const paper = { left: 10, top: 100, width: 320, height: 240 };

  test('a drag measures words from their stored place, not the rule they are drawn on', () => {
    const origin = { x: 500, y: 200 };                       // 48px down, drawn on the rule at 28px
    const drawn = { left: 58, top: 128, width: 224, height: 66 };
    const bounds = dragBounds(paper, drawn, { kind: 'text', origin });
    expect(bounds).toEqual({ left: 58, top: 148, width: 224, height: 66 });
    const extent = renderedObjectExtent(paper, bounds, origin);
    expect(extent.top).toBe(0);
    expect(extent.bottom).toBe(275);                         // their whole height stays on the paper
    expect(dragBounds(paper, drawn, { kind: 'stamp', origin })).toEqual(drawn);
  });

  test('an arrow key moves words one line each press, and everything else as before', () => {
    let y = 118;                                             // the second line
    const rows = [letterRow(y)];
    for (const step of [25, 25, 25, -25, -25, -25, -25, -25]) {
      y += canvasKeyDelta('text', [0, step], y)[1];
      rows.push(letterRow(y));
    }
    expect(rows).toEqual([1, 2, 3, 4, 3, 2, 1, 0, 0]);
    expect(canvasKeyDelta('text', [25, 0], y)).toEqual([25, 0]);
    expect(canvasKeyDelta('stamp', [0, 25], y)).toEqual([0, 25]);
  });

  test('words side by side on one line read left to right, wherever on it they were put', () => {
    const after = { id: 'a', type: 'text' as const, x: 650, y: 252, text: 'after' };
    const before = { id: 'b', type: 'text' as const, x: 350, y: 336, text: 'before' };
    expect(letterRow(after.y)).toBe(letterRow(before.y));
    expect(positionedTextReadingOrder([after, before]).map((box) => box.text)).toEqual(['before', 'after']);
  });

  test('a new box never starts on a line another box starts on', () => {
    const first = createPositionedTextBox([], [500, 240], 'one');
    const both = createPositionedTextBox(first, [100, 340], 'two');
    expect(letterRow(both[1]!.y)).toBe(letterRow(first[0]!.y) + 1);
    expect(both[1]!.y).toBeLessThanOrEqual(720);
    const past = createPositionedTextBox(first, [100, 340], 'two', new Map([['one', 3]]));
    expect(letterRow(past[1]!.y)).toBe(letterRow(first[0]!.y) + 3);          // clear of its other lines too
    const low = createPositionedTextBox([], [500, 720], 'low');
    expect(letterRow(createPositionedTextBox(low, [100, 720], 'up')[1]!.y)).toBe(letterRow(720) - 1);
    expect(createPositionedTextBox(first, [100, 340], 'none', new Map([['one', 9]]))).toHaveLength(2);
    const full = createPositionedTextBox([], [500, 30], 'full');
    expect(createPositionedTextBox(full, [100, 340], 'none', new Map([['full', 9]]))).toBe(full);
  });

  test('every paper is ruled to the height of its words', () => {
    const appCss = readFileSync('client/src/app.css', 'utf8');
    const canvasCss = readFileSync('client/src/owlery-canvas.css', 'utf8');
    const rule = (css: string, selector: string) => css.split(`\n${selector} {`)[1]?.split('}')[0] ?? '';
    for (const [selector, top] of [['.ow-bcast-letter', '12px'], ['.ow-open-parch,\n.ow-chest-parch', '13px']] as const) {
      const css = rule(appCss, selector);
      expect(css).toContain('background-size: 100% 28px;');
      expect(css).toContain(`background-position: 0 ${top};`);
      expect(css).toContain(`padding: ${top} 14px`);
    }
    expect(rule(appCss, '.ow-parch')).toContain('background-size: 100% 28px;');
    expect(rule(appCss, '.ow-message')).toContain('line-height: 28px;');
    expect(appCss).not.toMatch(/\.ow-panel-broadcast \.ow-message \{[^}]*line-height/);
    expect(canvasCss).toContain('top: round(down, var(--ow-y) + .5px, 28px) !important;');
    expect(rule(canvasCss, '.ow-positioned-text')).toContain('padding: 0 7px 10px;');
    expect(rule(appCss, '.ow-parch')).toContain('min-height: 240px;');
    expect(canvasCss).toContain('.ow-placed-words:not(.fc-letter-body) { min-height: 240px; }');
  });
});

describe('owlery voice controls', () => {
  const idle = () => {};

  test('recording renders a distinct Finish control, live timer, countdown, and visible discard', () => {
    const html = renderToStaticMarkup(
      createElement(VoiceToolControls, {
        supported: true,
        recording: true,
        elapsed: 50,
        disabled: false,
        requesting: false,
        uploading: false,
        startRecording: idle,
        stopRecording: idle,
      }),
    );

    expect(html).toContain('class="ow-voice-recording"');
    expect(html).toContain('class="ow-tool ow-voice-finish"');
    expect(html).toContain('⏹ Finish');
    expect(html).toContain('0:50');
    expect(html).toContain('0:10 left');
    expect(html).toContain('✕ Discard');
    expect(html).not.toContain('aria-pressed');
    expect(html).not.toContain('🎙 Voice');
  });

  test('a finished draft voice is a playable attachment with a visible remove control', () => {
    const html = renderToStaticMarkup(
      createElement(VoiceBlock, {
        from: 'Maya',
        voice: { media_id: 'voice-finished', seconds: 8 },
        draft: true,
        onRemove: idle,
        removeDisabled: true,
      }),
    );

    expect(html).toContain('Your recording · 0:08');
    expect(html).toContain('<audio');
    expect(html).toContain('controls=""');
    expect(html).toContain('aria-label="Play your recorded voice"');
    expect(html).toContain('src="/api/media/voice-finished"');
    expect(html).toContain('<button class="ow-voice-remove" type="button" disabled="">✕ Remove voice</button>');
  });

  test('finish, discard, cap, and remove share stopRecording without touching letter content', () => {
    const source = readFileSync('client/src/screens/Owlery.tsx', 'utf8');
    const stopStart = source.indexOf('  function stopRecording(discard: boolean) {');
    const stopEnd = source.indexOf('\n  async function startRecording()', stopStart);
    const stopBody = source.slice(stopStart, stopEnd);

    expect(stopStart).toBeGreaterThanOrEqual(0);
    expect(stopEnd).toBeGreaterThan(stopStart);
    expect(source).toContain('onClick={() => stopRecording(false)}');
    expect(source).toContain('onClick={() => stopRecording(true)}');
    expect(source).toContain('onRemove={() => stopRecording(true)}');
    expect(source).toContain('setTimeout(() => stopRecording(false), 60_000)');
    expect(source).toContain("recording ? 'Finish your recording first'");
    expect(source.match(/sessionRef\.current/g)).toHaveLength(8);
    for (const contentSetter of [
      'setAudience',
      'setTextBoxes',
      'setStrokes',
      'setInkOffset',
      'setStamps',
      'setCarriedStamp',
    ]) {
      expect(stopBody).not.toContain(contentSetter);
    }
  });
});

describe('owlery draggable parchment', () => {
  test('drag deltas update positioned objects while keeping them on the parchment', () => {
    const stamp = positionedStamp(1);
    expect(movePositionedObject(stamp, [275, 180])).toEqual({
      ...stamp,
      x: 285,
      y: 200,
    });
    expect(movePositionedObject(stamp, [-500, 1_500])).toEqual({
      ...stamp,
      x: 0,
      y: 1_000,
    });
    const words: PositionedText = {
      id: 'words',
      type: 'text',
      x: 500,
      y: 250,
      text: 'move me',
    };
    expect(movePositionedObject(words, [-125, 300])).toEqual({
      ...words,
      x: 375,
      y: 550,
    });
  });

  test('rendered box extents keep every edge of dragged text on the parchment', () => {
    const words: PositionedText = {
      id: 'words',
      type: 'text',
      x: 500,
      y: 250,
      text: 'A box whose whole rendered shape must stay recoverable',
    };
    const extent = renderedObjectExtent(
      { left: 0, top: 0, width: 320, height: 240 },
      { left: 48, top: 60, width: 224, height: 96 },
      words,
    );

    expect(extent).toEqual({ left: 350, right: 350, top: 0, bottom: 400 });
    expect(movePositionedObject(words, [-2_000, 2_000], extent)).toEqual({
      ...words,
      x: 350,
      y: 600,
    });
    expect(movePositionedObject(words, [2_000, -2_000], extent)).toEqual({
      ...words,
      x: 650,
      y: 0,
    });
  });

  test('edge ink handles grow inward to a genuine 44px target on mobile and desktop', () => {
    const topLeft = inkGroupBounds([{ p: [[0, 0]] }]);
    const bottomRight = inkGroupBounds([{ p: [[1000, 1000]] }]);
    expect(topLeft).not.toBeNull();
    expect(bottomRight).not.toBeNull();
    expect(inkHandlePlacement(topLeft!)).toEqual({
      horizontal: 'left',
      horizontalInset: 0,
      vertical: 'top',
      verticalInset: 0,
      width: 64,
      height: 64,
    });
    expect(inkHandlePlacement(bottomRight!)).toEqual({
      horizontal: 'right',
      horizontalInset: 0,
      vertical: 'bottom',
      verticalInset: 0,
      width: 64,
      height: 64,
    });

    for (const [surfaceWidth, surfaceHeight] of [[320, 240], [960, 540]]) {
      for (const bounds of [topLeft!, bottomRight!]) {
        const placement = inkHandlePlacement(bounds);
        const width = Math.min(
          surfaceWidth,
          Math.max(44, (placement.width / 1000) * surfaceWidth),
        );
        const height = Math.min(
          surfaceHeight,
          Math.max(44, (placement.height / 1000) * surfaceHeight),
        );
        const x = placement.horizontal === 'left'
          ? (placement.horizontalInset / 1000) * surfaceWidth
          : surfaceWidth - (placement.horizontalInset / 1000) * surfaceWidth - width;
        const y = placement.vertical === 'top'
          ? (placement.verticalInset / 1000) * surfaceHeight
          : surfaceHeight - (placement.verticalInset / 1000) * surfaceHeight - height;

        expect(width).toBeGreaterThanOrEqual(44);
        expect(height).toBeGreaterThanOrEqual(44);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x + width).toBeLessThanOrEqual(surfaceWidth);
        expect(y + height).toBeLessThanOrEqual(surfaceHeight);
      }
    }
  });

  test('arrow keys provide one deterministic bounded movement path for every object kind', () => {
    expect(canvasArrowDelta('ArrowLeft')).toEqual([-25, 0]);
    expect(canvasArrowDelta('ArrowRight')).toEqual([25, 0]);
    expect(canvasArrowDelta('ArrowUp')).toEqual([0, -25]);
    expect(canvasArrowDelta('ArrowDown')).toEqual([0, 25]);
    expect(canvasArrowDelta('Enter')).toBeNull();

    const stamp = { ...positionedStamp(1), x: 990 };
    expect(movePositionedObject(stamp, canvasArrowDelta('ArrowRight')!)).toEqual({
      ...stamp,
      x: 1000,
    });
    const strokes = [{ p: [[990, 500]] as [number, number][] }];
    expect(moveInkGroup({ strokes }, canvasArrowDelta('ArrowRight')!)).toEqual({
      strokes,
      offset: [10, 0],
    });
  });

  test('moving the ink group persists one additive offset without rewriting points', () => {
    const strokes = [
      { p: [[100, 200], [300, 400]] as [number, number][] },
      { p: [[450, 500], [600, 700]] as [number, number][] },
    ];
    const moved = moveInkGroup({ strokes }, [125, -75]);

    expect(moved).toEqual({ strokes, offset: [125, -75] });
    expect(moved.strokes).toBe(strokes);
    expect(moved.strokes[0]?.p).toBe(strokes[0]?.p);
    expect(moveInkGroup(moved, [-25, 50])).toEqual({
      strokes,
      offset: [100, -25],
    });
    expect(
      composePayload('leo', '', strokes, [], null, [], [125, -75]).ink_json,
    ).toBe(JSON.stringify({ strokes, offset: [125, -75] }));
  });

  test('every positioned object layers above the ink hit target', () => {
    expect(canvasLayer('ink', 999)).toBeLessThan(canvasLayer('text', 0));
    expect(canvasLayer('ink', 999)).toBeLessThan(canvasLayer('stamp', 0));
    expect(canvasLayer('stamp', 3)).toBeGreaterThan(canvasLayer('stamp', 2));
  });

  test('positioned readers preserve relative coordinates at two surface sizes', () => {
    const letter: Letter = {
      id: 'ow-positioned-reader',
      sender: 'maya',
      audience: 'everyone',
      body_text: 'words from the compatibility layer',
      ink: {
        strokes: [{ p: [[100, 200], [300, 400]] }],
        offset: [40, -30],
      },
      stamps: null,
      objects: {
        objects: [
          { id: 'words', type: 'text', x: 250, y: 750, text: 'placed words' },
          { id: 'seal', type: 'stamp', x: 800, y: 150, g: '✿', rotation: 9 },
        ],
      },
      voice: null,
      carried_by: 'Athena',
      sent_at: '2026-08-03T10:00:00.000Z',
      deliver_at: '2026-08-03T10:02:00.000Z',
    };
    const html = renderToStaticMarkup(
      createElement(LayeredLetter, { letter, from: 'Maya' }),
    );

    expect(html).toContain('ow-positioned-reader');
    expect(html).toContain('left:25%;top:75%');
    expect(html).not.toContain('top:min(');
    expect(html).toContain('left:80%;top:15%');
    expect(html).toContain('transform="translate(40 -30)"');
    expect(html).toContain('placed words');
    expect(html).not.toContain('words from the compatibility layer');
    expect(positionedPixels(letter.objects!.objects[0]!, 320, 180)).toEqual([
      80,
      135,
    ]);
    expect(positionedPixels(letter.objects!.objects[0]!, 960, 540)).toEqual([
      240,
      405,
    ]);

    const movedDrawingOnly = renderToStaticMarkup(
      createElement(LayeredLetter, {
        letter: { ...letter, body_text: null, objects: undefined },
        from: 'Maya',
      }),
    );
    expect(movedDrawingOnly).toContain('ow-positioned-reader');
    expect(movedDrawingOnly).toContain('transform="translate(40 -30)"');
  });

  test('reader text DOM order follows y, x, id while visual z-order stays original', () => {
    const objects: (PositionedText | PositionedStamp)[] = [
      { id: 'third', type: 'text', x: 500, y: 800, text: 'third words' },
      { id: 'seal', type: 'stamp', x: 500, y: 500, g: '✿' },
      { id: 'second', type: 'text', x: 600, y: 100, text: 'second words' },
      { id: 'first', type: 'text', x: 200, y: 100, text: 'first words' },
    ];
    const letter: Letter = {
      id: 'ow-reader-order',
      sender: 'maya',
      audience: 'everyone',
      body_text: 'compatibility text',
      ink: null,
      stamps: null,
      objects: { objects },
      voice: null,
      carried_by: 'Athena',
      sent_at: '2026-08-03T10:00:00.000Z',
      deliver_at: '2026-08-03T10:02:00.000Z',
    };
    const html = renderToStaticMarkup(
      createElement(LayeredLetter, { letter, from: 'Maya' }),
    );

    expect(positionedTextReadingOrder(objects)).toEqual([
      objects[3] as PositionedText,
      objects[2] as PositionedText,
      objects[0] as PositionedText,
    ]);
    expect(html.indexOf('first words')).toBeLessThan(html.indexOf('second words'));
    expect(html.indexOf('second words')).toBeLessThan(html.indexOf('third words'));
    expect(html).toContain('z-index:13">first words');
    expect(html).toContain('z-index:12">second words');
    expect(html).toContain('z-index:10">third words');
  });

  test('legacy letters keep their one-block text, corner stamp, and unshifted ink markup', () => {
    const legacy: Letter = {
      id: 'ow-legacy-reader',
      sender: 'maya',
      audience: 'everyone',
      body_text: 'legacy words',
      ink: { strokes: [{ p: [[1, 2], [3, 4]] }] },
      stamps: { placed: [{ g: '★', slot: 2 }] },
      voice: null,
      carried_by: 'Athena',
      sent_at: '2026-08-03T10:00:00.000Z',
      deliver_at: '2026-08-03T10:02:00.000Z',
    };
    const html = renderToStaticMarkup(
      createElement(LayeredLetter, { letter: legacy, from: 'Maya' }),
    );

    expect(html).toContain('<p class="ow-message">legacy words</p>');
    expect(html).toContain('class="ow-pressed ow-slot-2"');
    expect(html).toContain('points="1,2 3,4"');
    expect(html).not.toContain('ow-positioned-reader');
    expect(html).not.toContain('<g transform=');
  });

  test('drag surfaces are HTML and updater callbacks never read live events or refs', () => {
    const source = readFileSync('client/src/screens/Owlery.tsx', 'utf8');
    // The wall's post lives behind THE DAY on the 1920x1080 wall (run ISA burrow-wall-command-center).
    const panelSource = readFileSync('client/src/wall/views/WallDay.tsx', 'utf8');
    const canvasCss = readFileSync('client/src/owlery-canvas.css', 'utf8');

    expect(source).toContain('className="ow-ink-drag-handle"');
    expect(source).toContain('className="ow-object-drag-handle"');
    expect(source).not.toContain('<svg className="ow-ink-drag-handle"');
    expect(source).toContain('const nextPosition = movePositionedObject(origin, delta, extent);');
    expect(source).toContain("const touch = event.pointerType === 'touch';");
    expect(source).toContain('}, 320);');
    expect(source).toContain('setStamps((current) =>');
    expect(source).toContain('setTextBoxes((current) =>');
    expect(canvasCss).toContain('touch-action: none;');
    expect(canvasCss).toContain('min-width: 44px;');
    expect(source).toContain('aria-label={`Move ${stamp.g} stamp`}');
    expect(source).toContain('aria-label={`Remove ${stamp.g} stamp`}');
    const stampShellRule = canvasCss.match(/\.ow-positioned-stamp-shell\s*\{([^}]*)\}/)?.[1] ?? '';
    const positionedStampRule = canvasCss.match(/\.ow-positioned-stamp\s*\{([^}]*)\}/)?.[1] ?? '';
    const stampMoveRule = canvasCss.match(/\.ow-stamp-drag-handle\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(stampShellRule).toContain('grid-template-columns: repeat(2, 44px);');
    expect(stampShellRule).toContain('transform: translate(-22px, -50%);');
    expect(positionedStampRule).toContain('position: relative;');
    expect(positionedStampRule).toContain('grid-column: 1;');
    expect(stampMoveRule).toContain('grid-column: 2;');
    for (const className of [
      'ow-object-drag-handle',
      'ow-ink-drag-handle',
      'ow-stamp-drag-handle',
    ]) {
      const controlStart = source.indexOf(`className="${className}"`);
      expect(controlStart).toBeGreaterThanOrEqual(0);
      const terminator = className === 'ow-ink-drag-handle' ? '/>' : '</button>';
      const controlEnd = source.indexOf(terminator, controlStart);
      expect(controlEnd).toBeGreaterThan(controlStart);
      expect(source.slice(controlStart, controlEnd)).toContain('onKeyDown=');
    }
    expect(source.match(/<LayeredLetter letter=/g)?.length).toBeGreaterThanOrEqual(4);
    expect(panelSource).toContain('<LayeredLetter');

    const updaterBodies = [...source.matchAll(/set(?:Stamps|TextBoxes|Strokes)\(\(current\)\s*=>\s*\{([\s\S]*?)\n\s*\}\);/g)]
      .map((match) => match[1] ?? '');
    expect(updaterBodies.length).toBeGreaterThan(0);
    for (const body of updaterBodies) {
      expect(body).not.toContain('event.');
      expect(body).not.toContain('currentTarget');
      expect(body).not.toMatch(/=\s*\w+Ref\.current/);
    }
  });
});
