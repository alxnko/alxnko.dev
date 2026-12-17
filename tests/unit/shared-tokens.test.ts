import { describe, expect, it } from 'vitest';
import tokens from '../../design/tokens.json';
import { gen } from '../../scripts/gen-tokens';

const ROLE_TO_LOCAL = {
  bg: ['--c-bg', 'bg'],
  surface: ['--c-surface', 'surface'],
  'surface-raised': ['--c-surface-raised', 'surfaceRaised'],
  fg: ['--c-fg', 'fg'],
  'fg-muted': ['--c-fg-muted', 'fgMuted'],
  line: ['--c-line', 'line'],
  accent: ['--c-accent-fill', 'accentFill'],
  'on-accent': ['--c-on-accent', 'onAccent'],
  'accent-text': ['--c-accent', 'accent'],
  success: ['--c-ok', 'ok'],
  warning: ['--c-warn', 'warn'],
  danger: ['--c-danger', 'danger'],
  info: ['--c-info', 'info'],
  focus: ['--c-focus', 'focus'],
  scrim: ['--c-scrim', 'scrim'],
} as const;

const RGB_VAR: Record<'dark' | 'light', Record<string, string>> = {
  dark: { accent: 'dark', accentFill: 'fill', onAccent: 'on', focus: 'dark' },
  light: { accent: 'light', accentFill: 'fill', onAccent: 'on', focus: 'light' },
};

const decls = (body: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) {
    const [, name, value] = m;
    if (out.has(name)) throw new Error(`duplicate --${name} in block`);
    out.set(name, value.trim());
  }
  return out;
};

const scope = (css: string, selector: string): Map<string, string> => {
  const i = css.indexOf(`${selector} {`);
  if (i < 0) throw new Error(`missing ${selector} block`);
  const start = css.indexOf('{', i) + 1;
  const end = css.indexOf('}', start);
  return decls(css.slice(start, end));
};

describe('canonical shared token aliases (v1)', () => {
  const css = gen(tokens);
  const scopes = {
    dark: scope(css, ':root'),
    light: scope(css, ':root[data-theme="light"]'),
    systemLight: scope(css, ':root:not([data-theme="dark"])'),
  };
  const colorAliasKeys = Object.keys(ROLE_TO_LOCAL).map((role) => `meow-color-${role}`).sort();
  const rootOnlyKeys = [
    ...Array.from({ length: 8 }, (_, i) => `meow-space-${i + 1}`),
    'meow-radius-sm',
    'meow-radius-md',
    'meow-radius-lg',
    ...['xs', 'sm', 'md', 'base', 'lg', 'xl', '2xl'].map((role) => `meow-font-size-${role}`),
    'meow-font-weight-regular',
    'meow-font-weight-medium',
    'meow-font-weight-semibold',
    'meow-font-weight-bold',
  ];

  const colorScopes = [
    ['dark', 'dark', scopes.dark],
    ['light', 'light', scopes.light],
    ['systemLight', 'light', scopes.systemLight],
  ] as const;

  for (const [name, theme, declarations] of colorScopes) {
    it(`${name}: emits every canonical colour alias to the same-block local property`, () => {
      expect(
        [...declarations.keys()].filter((k) => k.startsWith('meow-color-')).sort(),
      ).toEqual(colorAliasKeys);
      for (const [role, [local, sourceKey]] of Object.entries(ROLE_TO_LOCAL)) {
        expect(declarations.get(`meow-color-${role}`)).toBe(`var(${local})`);
        expect(declarations.has(local.slice(2))).toBe(true);
        const raw = tokens.semantic[theme][sourceKey as keyof (typeof tokens.semantic)['dark']];
        const rgb = RGB_VAR[theme][sourceKey];
        expect(declarations.get(local.slice(2))).toBe(
          rgb ? `var(--rgb-${rgb}, ${raw})` : raw,
        );
      }
    });

    if (theme === 'light') {
      it(`${name}: contains no root-only aliases`, () => {
        expect(
          [...declarations.keys()].filter(
            (k) => k.startsWith('meow-') && !k.startsWith('meow-color-'),
          ),
        ).toEqual([]);
      });
    }
  }

  it(':root emits spacing, radius, type scale and weight aliases once', () => {
    const root = scopes.dark;
    expect(
      [...root.keys()].filter((k) => k.startsWith('meow-')).sort(),
    ).toEqual([...colorAliasKeys, ...rootOnlyKeys].sort());

    tokens.space.slice(1).forEach((value, i) => {
      expect(root.get(`meow-space-${i + 1}`)).toBe(`var(--sp-${i + 1})`);
      expect(root.get(`sp-${i + 1}`)).toBe(`${value}px`);
    });

    const radius: [string, string, string][] = [
      ['sm', 's', '2'],
      ['md', 'm', '4'],
      ['lg', 'l', '8'],
    ];
    for (const [role, local, value] of radius) {
      expect(root.get(`meow-radius-${role}`)).toBe(`var(--r-${local})`);
      expect(root.get(`r-${local}`)).toBe(`${value}px`);
    }
    expect(css).not.toContain('--meow-radius-xl');

    ['xs', 'sm', 'md', 'base', 'lg', 'xl', '2xl'].forEach((role, i) => {
      expect(root.get(`meow-font-size-${role}`)).toBe(`var(--fs-${i + 1})`);
      expect(root.get(`fs-${i + 1}`)).toBe(`${tokens.type.scale[i] / 16}rem`);
    });

    expect(root.get('meow-font-weight-regular')).toBe('400');
    expect(root.get('meow-font-weight-medium')).toBe('500');
    expect(root.get('meow-font-weight-semibold')).toBe('600');
    expect(root.get('meow-font-weight-bold')).toBe('700');
  });

  it('keeps local custom properties authoritative in every scope', () => {
    for (const local of Object.values(ROLE_TO_LOCAL).map(([name]) => name.slice(2))) {
      for (const declarations of Object.values(scopes)) {
        expect(declarations.has(local)).toBe(true);
      }
    }
  });
});
