import {Hct, QuantizerCelebi, Score, SchemeTonalSpot, hexFromArgb, argbFromRgb} from './material-color.js';

// Keep Material's image quantization and HCT calculations off the playback/UI thread.
self.onmessage = ({data: {id, pixels, hue}}) => {
  const fallback = Hct.from((hue + 25) % 360, 48, 55).toInt();
  let seed = fallback;
  if (pixels) {
    const colors = [];
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] === 255) colors.push(argbFromRgb(pixels[i], pixels[i + 1], pixels[i + 2]));
    }
    [seed] = Score.score(QuantizerCelebi.quantize(colors, 64), {desired: 1, fallbackColorARGB: fallback});
  }
  const source = Hct.fromInt(seed);
  const scheme = new SchemeTonalSpot(source, true, 0);
  const roles = {
    primary: scheme.primary,
    'on-primary': scheme.onPrimary,
    selected: scheme.primaryContainer,
    'on-selected': scheme.onPrimaryContainer,
    secondary: scheme.secondary,
    'secondary-container': scheme.secondaryContainer,
    tertiary: scheme.tertiary,
    surface: scheme.surfaceContainerLow,
    panel: scheme.surfaceContainer,
    raised: scheme.surfaceContainerHigh,
    field: scheme.surfaceContainerHighest,
    text: scheme.onSurface,
    muted: scheme.onSurfaceVariant,
    outline: scheme.outlineVariant,
    inverse: scheme.inverseSurface,
    'on-inverse': scheme.inverseOnSurface
  };
  const palette = Object.fromEntries(Object.entries(roles).map(([name, argb]) => [name, hexFromArgb(argb)]));
  self.postMessage({id, palette, hue: source.hue});
};
