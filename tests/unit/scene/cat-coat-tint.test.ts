import { describe, expect, it } from 'vitest';
import tokens from '../../../design/tokens.json';
import { catTint, linear, PRESET_NAMES } from '../../../src/lib/rgb';

const jade = tokens.primitive.scene.cat;
const coat = (spec: string) => catTint(spec, spec, jade);

describe('cat resin', () => {
  it('keeps jade by default and with the lights off', () => {
    expect(coat('green')).toEqual(linear(jade));
    expect(catTint('off', 'pink', jade)).toEqual(linear(jade));
  });

  it('keeps the bright presets distinct from the cream markings', () => {
    expect(coat('red')[0] - coat('red')[1]).toBeGreaterThan(0.65);
    expect(coat('blue')[2] - coat('blue')[0]).toBeGreaterThan(0.65);
    expect(coat('yellow')[1] - coat('yellow')[2]).toBeGreaterThan(0.55);
    expect(Math.min(...coat('white'))).toBeGreaterThan(0.8);
  });

  it('preserves hue and room for shadows even at the extremes', () => {
    for (const spec of [...PRESET_NAMES, '#000000', '#ffffff', '#100624', '#ff0000', '#0000ff']) {
      const [r, g, b] = coat(spec);
      expect(0.2126 * r + 0.7152 * g + 0.0722 * b, spec).toBeGreaterThan(0.23);
      expect(Math.max(r, g, b), spec).toBeLessThanOrEqual(1);
    }
    expect(coat('red')[0]).toBeGreaterThan(coat('red')[2]);
    expect(coat('blue')[2]).toBeGreaterThan(coat('blue')[0]);
    expect(coat('#000000')[0]).toBeLessThan(coat('#ffffff')[0]);
  });
});
