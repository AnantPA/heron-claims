import { createTheme, type ComboboxProps, type MantineColorsTuple, type ScrollAreaProps } from '@mantine/core';

// Heron blue: a cool steel blue taken from the bird's grey-blue plumage; primary actions and links.
const heron: MantineColorsTuple = ['#eef4f7', '#dce7ed', '#b6cedb', '#8db3c8', '#6b9bb7', '#5589a9', '#457b9c', '#376986', '#2e5e74', '#204a5d'];
// Reed: approved / settled / on time.
const reed: MantineColorsTuple = ['#f1f6ed', '#e2ebda', '#c4d6b2', '#a4c088', '#89ad66', '#78a150', '#6c9645', '#5e7f45', '#4e6b38', '#3d572a'];
// Amber: due soon / needs attention.
const amber: MantineColorsTuple = ['#fdf6e8', '#f8ead0', '#f0d39f', '#e8bb6a', '#e1a63f', '#dc9923', '#d99114', '#c07e08', '#a86a12', '#8a5600'];
// Brick: overdue / denied / failed.
const brick: MantineColorsTuple = ['#fdeeed', '#f6dcda', '#ebb5b1', '#e08c86', '#d76a62', '#d1544b', '#cf483f', '#b8392f', '#b3261e', '#8f1d17'];

/**
 * Every select-style dropdown: lifted off the page with a shadow (they open over cards and tables of
 * the same white), tall enough to show the longest short list (the seven claim states) without
 * scrolling, and with a visible scrollbar when a long list does scroll.
 */
export const combobox: ComboboxProps = { shadow: 'md', transitionProps: { transition: 'pop-top-left', duration: 120 } };
const scrollArea: ScrollAreaProps = { type: 'auto' };
const listDefaults = { comboboxProps: combobox, maxDropdownHeight: 300, scrollAreaProps: scrollArea };

export const theme = createTheme({
  primaryColor: 'heron',
  primaryShade: 8,
  colors: { heron, reed, amber, brick },
  fontFamily: "'Public Sans Variable', system-ui, sans-serif",
  headings: { fontFamily: "'Public Sans Variable', system-ui, sans-serif", fontWeight: '650' },
  black: '#1e2b33',
  defaultRadius: 'sm',
  cursorType: 'pointer',
  respectReducedMotion: true,
  components: {
    Table: { defaultProps: { verticalSpacing: 'xs', highlightOnHover: true } },
    Badge: { defaultProps: { radius: 'sm', variant: 'light' }, styles: { root: { textTransform: 'none', fontWeight: 600, letterSpacing: 0, maxWidth: 'none', flexShrink: 0, overflow: 'visible' }, label: { overflow: 'visible' } } },
    Card: { defaultProps: { radius: 'md' } },
    Modal: { defaultProps: { radius: 'md' } },
    Popover: { defaultProps: { shadow: 'md' } },
    Menu: { defaultProps: { shadow: 'md' } },
    Select: { defaultProps: listDefaults },
    MultiSelect: { defaultProps: listDefaults },
    Autocomplete: { defaultProps: listDefaults },
    TagsInput: { defaultProps: listDefaults },
  },
});
