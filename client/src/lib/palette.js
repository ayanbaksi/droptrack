// Rider series colours for charts. These are slots 1-4 of the documented categorical palette,
// in fixed order, one set per theme (validated with the dataviz palette script: adjacent
// pairs pass in both themes; light-theme contrast is relieved by the legend, direct labels
// and the table view). The map does NOT colour riders by identity: four colours can't stay
// pairwise distinct as map marks, so the map uses name labels and selection instead.
export const SERIES = {
  light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
  dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
};
export const seriesColor = (theme, i) => SERIES[theme === 'light' ? 'light' : 'dark'][((i ?? 0) % 8 + 8) % 8];
