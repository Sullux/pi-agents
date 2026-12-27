const THEME = {
  bg: '#16161e',
  panelBg: '#1a1b26',
  cardBg: '#24283b',
  headerBg: '#1f2335',
  footerBg: '#1f2335',
  borderMuted: '#3b4261',
  borderFocus: '#7aa2f7',
  borderEdit: '#9ece6a',
  fg: '#c0caf5',
  muted: '#565f89',
  accent: '#7aa2f7',
  green: '#9ece6a',
  yellow: '#e0af68',
  red: '#f7768e',
  cyan: '#7dcfff',
  magenta: '#bb9af7',
  navBadgeBg: '#3d59a1',
  editBadgeBg: '#414868',
  seqBadgeBg: '#9ece6a',
}

const DOUBLE_BORDER = {
  tl: '╔',
  tr: '╗',
  bl: '╚',
  br: '╝',
  tc: '═',
  bc: '═',
  lc: '║',
  rc: '║',
}

const ROUNDED_BORDER = {
  tl: '╭',
  tr: '╮',
  bl: '╰',
  br: '╯',
  tc: '─',
  bc: '─',
  lc: '│',
  rc: '│',
}

const detectCapabilities = (env = process.env) => {
  const term = String(env.TERM || '').toLowerCase()
  const termProg = String(env.TERM_PROGRAM || '').toLowerCase()
  const kittyGraphics = Boolean(
    env.KITTY_WINDOW_ID ||
    term.includes('kitty') ||
    termProg.includes('ghostty') ||
    termProg.includes('wezterm'),
  )
  const truecolor =
    String(env.COLORTERM || '').toLowerCase() === 'truecolor' ||
    String(env.COLORTERM || '').toLowerCase() === '24bit' ||
    kittyGraphics
  return { truecolor, kittyGraphics }
}

const paneBorderStyle = (focused, edit = false) => ({
  ...(focused ? DOUBLE_BORDER : ROUNDED_BORDER),
  fg: edit ? THEME.borderEdit : focused ? THEME.borderFocus : THEME.borderMuted,
  bg: THEME.panelBg,
})

const mapSpanColor = (fg) => {
  if (!fg) return THEME.fg
  const table = {
    cyan: THEME.cyan,
    green: THEME.green,
    yellow: THEME.yellow,
    magenta: THEME.magenta,
    red: THEME.red,
    blue: THEME.accent,
  }
  return table[fg] || fg
}

const INPUT_CARET = {
  mode: 'block',
  bg: THEME.yellow,
  fg: THEME.bg,
}

module.exports = {
  THEME,
  INPUT_CARET,
  detectCapabilities,
  paneBorderStyle,
  mapSpanColor,
}
