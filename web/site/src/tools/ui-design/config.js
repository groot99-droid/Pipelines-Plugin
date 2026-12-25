// Tables of the ui-design catalogue search, carried over from the Python tool
// (plugins/ui-design/catalog/scripts/core.py). Values here must stay equal to the
// tool's; web/scripts/tests/ui-design-parity.test.mjs compares the two on every run.
//
// Plain data, no DOM, no Node: the same file is read by the build script, the
// tests and the browser.

export const MAX_RESULTS = 3;

// Search columns are the tool's CSV_CONFIG[..].search_cols, in the tool's order:
// the order decides how a row's text is joined before it is indexed.
// "show" are the columns of the result table; "more" open under a row.
export const DOMAINS = {
  style: {
    label: 'Styles',
    file: 'styles.csv',
    searchCols: ['Style ID', 'Style Category', 'Aliases', 'Keywords', 'Best For', 'Type', 'AI Prompt Keywords'],
    show: ['Style Category', 'Type', 'Keywords', 'Best For'],
    more: ['Aliases', 'Status', 'Preferred Mode', 'Primary Colors', 'Effects & Animation', 'Light Mode ✓', 'Dark Mode ✓',
      'Performance', 'Accessibility', 'Framework Compatibility', 'Complexity', 'AI Prompt Keywords',
      'CSS/Technical Keywords', 'Implementation Checklist', 'Design System Variables'],
    logic: ['Style ID', 'Status', 'Parent Style ID', 'Replacement Domain', 'Replacement ID'],
  },
  color: {
    label: 'Colours',
    file: 'colors.csv',
    searchCols: ['Product Type', 'Notes'],
    show: ['Product Type', 'Primary', 'Secondary', 'Accent', 'Background', 'Foreground'],
    more: ['On Primary', 'On Secondary', 'On Accent', 'Card', 'Card Foreground', 'Muted', 'Muted Foreground',
      'Border', 'Destructive', 'On Destructive', 'Ring', 'Notes'],
    logic: [],
  },
  typography: {
    label: 'Font pairings',
    file: 'typography.csv',
    searchCols: ['Font Pairing Name', 'Category', 'Mood/Style Keywords', 'Best For', 'Heading Font', 'Body Font'],
    show: ['Font Pairing Name', 'Category', 'Heading Font', 'Body Font'],
    more: ['Mood/Style Keywords', 'Best For', 'Notes'],
    logic: [],
  },
  'google-fonts': {
    label: 'Fonts',
    file: 'google-fonts.csv',
    searchCols: ['Family', 'Category', 'Stroke', 'Classifications', 'Keywords', 'Subsets', 'Designers'],
    show: ['Family', 'Category', 'Licence', 'Styles'],
    more: ['Stroke', 'Classifications', 'Variable Axes', 'Subsets', 'Designers', 'Popularity Rank', 'Keywords'],
    logic: [],
  },
  icons: {
    label: 'Icons',
    file: 'icons.csv',
    searchCols: ['Category', 'Icon Name', 'Keywords', 'Best For', 'Library'],
    show: ['Icon Name', 'Category', 'Library', 'Best For'],
    more: ['Keywords', 'Import Code', 'Usage', 'Style', 'Semantic Role', 'Allowed Contexts'],
    logic: [],
  },
  ux: {
    label: 'UX rules',
    file: 'ux-guidelines.csv',
    searchCols: ['Category', 'Issue', 'Description', 'Platform'],
    show: ['Category', 'Issue', 'Platform', 'Severity', 'Description'],
    more: ['Do', "Don't", 'Code Example Good', 'Code Example Bad'],
    logic: [],
  },
  product: {
    label: 'Products',
    file: 'products.csv',
    searchCols: ['Product Type', 'Keywords', 'Primary Style Recommendation', 'Key Considerations'],
    show: ['Product Type', 'Primary Style Recommendation', 'Landing Page Pattern', 'Color Palette Focus'],
    more: ['Keywords', 'Secondary Styles', 'Dashboard Style (if applicable)', 'Key Considerations'],
    logic: [],
  },
  landing: {
    label: 'Landing pages',
    file: 'landing.csv',
    searchCols: ['Pattern ID', 'Pattern Name', 'Aliases', 'Keywords', 'Conversion Optimization', 'Section Order'],
    show: ['Pattern Name', 'Section Order', 'Primary CTA Placement'],
    more: ['Aliases', 'Keywords', 'Color Strategy', 'Conversion Optimization'],
    logic: ['Pattern ID'],
  },
  chart: {
    label: 'Charts',
    file: 'charts.csv',
    searchCols: ['Data Type', 'Keywords', 'Best Chart Type', 'When to Use', 'When NOT to Use', 'Accessibility Notes'],
    show: ['Data Type', 'Best Chart Type', 'When to Use'],
    more: ['Keywords', 'Secondary Options', 'When NOT to Use', 'Data Volume Threshold', 'Color Guidance',
      'Accessibility Grade', 'Accessibility Risk', 'Accessibility Notes', 'A11y Fallback',
      'Library Recommendation', 'Interactive Level'],
    logic: [],
  },
  gsap: {
    label: 'Motion',
    file: 'motion.csv',
    searchCols: ['Category', 'Intensity Tier', 'Keywords', 'Trigger'],
    show: ['Category', 'Intensity Tier', 'Trigger', 'Duration', 'Easing'],
    more: ['Keywords', 'Spring Params', 'GSAP Snippet', 'CSS Snippet', 'Reduced Motion', 'Framework Notes',
      'Do', "Don't", 'Performance Notes'],
    logic: [],
  },
  react: {
    label: 'React performance',
    file: 'react-performance.csv',
    searchCols: ['Category', 'Issue', 'Keywords', 'Description'],
    show: ['Category', 'Issue', 'Severity', 'Description'],
    more: ['Keywords', 'Platform', 'Do', "Don't", 'Code Example Good', 'Code Example Bad'],
    logic: [],
  },
  web: {
    label: 'App interface',
    file: 'app-interface.csv',
    searchCols: ['Category', 'Issue', 'Keywords', 'Description'],
    show: ['Category', 'Issue', 'Severity', 'Description'],
    more: ['Keywords', 'Platform', 'Do', "Don't", 'Code Example Good', 'Code Example Bad'],
    logic: [],
  },
};

export const DOMAIN_KEYS = Object.keys(DOMAINS);

// Stacks, in the tool's order (STACK_CONFIG).
export const STACKS = [
  'react', 'nextjs', 'vue', 'svelte', 'astro', 'swiftui', 'react-native', 'flutter', 'nuxtjs', 'nuxt-ui',
  'html-tailwind', 'shadcn', 'jetpack-compose', 'threejs', 'angular', 'laravel', 'javafx', 'wpf', 'winui',
  'avalonia', 'uno', 'uwp',
];

export const STACK_LABELS = {
  react: 'React', nextjs: 'Next.js', vue: 'Vue', svelte: 'Svelte', astro: 'Astro', swiftui: 'SwiftUI',
  'react-native': 'React Native', flutter: 'Flutter', nuxtjs: 'Nuxt', 'nuxt-ui': 'Nuxt UI',
  'html-tailwind': 'HTML and Tailwind', shadcn: 'shadcn/ui', 'jetpack-compose': 'Jetpack Compose',
  threejs: 'three.js', angular: 'Angular', laravel: 'Laravel', javafx: 'JavaFX', wpf: 'WPF', winui: 'WinUI',
  avalonia: 'Avalonia', uno: 'Uno Platform', uwp: 'UWP',
};

export const STACK_COLS = {
  searchCols: ['Category', 'Guideline', 'Description', 'Do', "Don't", 'Code Good', 'Code Bad'],
  show: ['Category', 'Guideline', 'Severity', 'Description'],
  more: ['Do', "Don't", 'Code Good', 'Code Bad', 'Applies To', 'Status', 'Verified At', 'Docs URL'],
  logic: ['Status', 'Applies To'],
};

// Version tuples of the current generation of each stack (STACK_CURRENT_VERSIONS).
export const STACK_CURRENT_VERSIONS = {
  react: [19], nextjs: [16], vue: [3], svelte: [5], astro: [7], angular: [22], 'html-tailwind': [4],
  nuxtjs: [4], 'nuxt-ui': [4],
  'react-native': [0, 86], flutter: [3, 44], swiftui: [16], 'jetpack-compose': [1, 11], avalonia: [12],
  winui: [3], javafx: [26], threejs: [0, 185], laravel: [13],
};
export const LEGACY_ONLY_STACKS = ['uwp'];

// Regular-expression sources for a stack's name in a query (_STACK_QUERY_NAMES).
// "\s" is replaced by Python's own whitespace class when the pattern is built.
export const STACK_QUERY_NAMES = {
  react: 'react',
  nextjs: 'next(?:\\.js|js)?',
  vue: 'vue',
  svelte: 'svelte',
  astro: 'astro',
  angular: 'angular',
  'html-tailwind': 'tailwind(?:\\s*css)?',
  nuxtjs: 'nuxt(?:\\.js|js)?',
  'nuxt-ui': 'nuxt\\s*ui',
  'react-native': 'react(?:\\s|-)*native',
  flutter: 'flutter',
  swiftui: '(?:ios|swiftui\\s+ios)',
  'jetpack-compose': '(?:jetpack\\s*)?compose',
  avalonia: 'avalonia',
  winui: 'winui',
  javafx: 'javafx',
  threejs: 'three(?:\\.js|js)?',
  laravel: 'laravel',
};

// Score floors and coverage floors (_DOMAIN_SCORE_FLOORS, _SEARCH_THRESHOLDS, _STACK_THRESHOLD).
const SCORE_FLOORS = { style: 4.3, landing: 4.0, product: 6.0, icons: 5.8, react: 3.3 };
export const SEARCH_THRESHOLDS = Object.fromEntries(
  DOMAIN_KEYS.map((d) => [d, { minScore: SCORE_FLOORS[d] ?? 0.0, minMargin: 0.0, minCoverage: d === 'landing' ? 0.5 : 0.0 }]),
);
export const STACK_THRESHOLD = { minScore: 3.6, minMargin: 0.0, minCoverage: 1 / 3 };
export const NO_THRESHOLD = { minScore: 0.0, minMargin: 0.0, minCoverage: 0.0 };

export const STYLE_IDENTITY_FIELDS = ['Style ID', 'Style Category', 'Aliases'];
export const LANDING_IDENTITY_FIELDS = ['Pattern ID', 'Pattern Name', 'Aliases'];

// Words that route a query to a domain but are not in that domain's rows; where a
// replacement is given it is added to the query (_DOMAIN_QUERY_REWRITES).
export const DOMAIN_QUERY_REWRITES = {
  color: {},
  landing: { testimonial: 'testimonials' },
  style: {},
  ux: { ux: 'accessibility', usability: 'accessibility', wcag: 'accessibility' },
  'google-fonts': { typography: 'font' },
  icons: {},
  gsap: { gsap: 'animation', scrolltrigger: 'scroll' },
  react: { nextjs: 'react', usecallback: 'memoization', useeffect: 'effects' },
  web: { aria: 'accessibility', outline: 'focus', autocomplete: 'input' },
};

// The routing words of each domain (_domain_keywords). The product list is built
// by the tool from products.csv; it has no rewrites, so it changes no search and
// is left out here.
export const DOMAIN_KEYWORDS = {
  color: ['color', 'palette', 'hex', 'rgb', 'token', 'semantic', 'accent', 'destructive', 'muted', 'foreground'],
  chart: ['time series', 'chart', 'graph', 'visualization', 'trend', 'bar chart', 'pie', 'scatter', 'heatmap', 'funnel', 'forecast'],
  landing: ['landing', 'page', 'cta', 'conversion', 'hero', 'testimonial', 'pricing', 'section'],
  product: [],
  style: ['style', 'design', 'ui', 'minimalism', 'glassmorphism', 'neumorphism', 'brutalism', 'dark mode', 'flat', 'aurora', 'css', 'implementation', 'variable', 'checklist', 'tailwind'],
  ux: ['ux', 'usability', 'accessibility', 'wcag', 'touch', 'scroll', 'animation', 'keyboard', 'navigation', 'mobile'],
  typography: ['font pairing', 'typography pairing', 'heading font', 'body font'],
  'google-fonts': ['google font', 'font family', 'font weight', 'font style', 'variable font', 'noto', 'font for', 'find font', 'font subset', 'font language', 'monospace font', 'serif font', 'sans serif font', 'display font', 'handwriting font', 'font', 'typography', 'serif', 'sans'],
  icons: ['icon', 'icons', 'lucide', 'phosphor', 'heroicons', 'symbol', 'glyph', 'pictogram', 'svg icon'],
  gsap: ['gsap', 'quickto', 'scrolltrigger', 'stagger', 'magnetic cursor', 'parallax', 'page transition', 'scroll reveal', 'scroll-triggered', 'scrollytelling', 'flip plugin', 'splittext', 'shimmer', 'skeleton loader'],
  react: ['react', 'next.js', 'nextjs', 'suspense', 'memo', 'usecallback', 'useeffect', 'rerender', 'bundle', 'waterfall', 'barrel', 'dynamic import', 'rsc', 'server component'],
  web: ['aria', 'focus', 'outline', 'semantic', 'virtualize', 'autocomplete', 'form', 'input type', 'preconnect', 'drag reorder', 'single pointer', 'touch target', 'native accessibility'],
};

// Short words that carry no signal (_STOPWORDS).
export const STOPWORDS = new Set([
  'to', 'in', 'on', 'at', 'is', 'of', 'by', 'or', 'an', 'if', 'no', 'so',
  'do', 'be', 'we', 'it', 'as', 'the', 'and', 'for', 'are', 'was',
]);

// Spelling variants folded to one form before indexing and searching (_SYNONYMS).
export const SYNONYMS = {
  'q&a': 'question answer',
  'e-commerce': 'ecommerce',
  'dark-mode': 'dark',
  darkmode: 'dark',
  'light-mode': 'light',
  lightmode: 'light',
  a11y: 'accessibility',
  nav: 'navigation',
  'sign-up': 'signup',
  'log-in': 'login',
  colour: 'color',
  colours: 'colors',
  customisation: 'customization',
  organisation: 'organization',
  behaviour: 'behavior',
  'ux/ui': 'ux ui',
};

/** Every column of a domain or of the stacks that the data files must carry. */
export function keptColumns(cfg) {
  return [...new Set([...cfg.searchCols, ...cfg.show, ...cfg.more, ...(cfg.logic || [])])];
}
