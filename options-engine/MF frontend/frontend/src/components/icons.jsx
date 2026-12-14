/**
 * Leverage icon vocabulary — the single premium icon set (Phosphor Icons, MIT).
 *
 * One source of truth for every icon in the app so the visual language never
 * drifts. Default `weight` / `size` / `color` are inherited from the global
 * `<IconContext>` in `main.jsx`; pass `weight` explicitly for emphasis, e.g.
 * `weight="duotone"` for navigation and section headers, `weight="bold"` for
 * tiny inline glyphs. Phosphor is tree-shakeable, so only used icons ship.
 */
export {
  // Navigation / sections
  SquaresFour, SlidersHorizontal, GitDiff, Target, Compass, Stack, House,
  ChartLineUp, TrendUp, Pulse, Brain, Briefcase, Calculator, Flask,
  Stethoscope, FileText, User,
  // Actions / chrome
  MagnifyingGlass, X, Check, Plus, PencilSimple, ArrowLeft, ArrowRight, ArrowUpRight,
  CaretRight, CaretDown, CaretUp, List, ArrowsClockwise, CircleNotch,
  PaperPlaneTilt, Square, Trash, Wrench, BookOpen, ClockCounterClockwise,
  WarningCircle, Info,
  // Auth / forms
  Envelope, Lock, Eye, EyeSlash,
  // Domain
  ShieldCheck, ShieldChevron, Scales, Warning, Database, Clock, Palette,
  GitBranch, PushPin, PushPinSlash, Star, Columns, BookmarkSimple, Lightning,
} from '@phosphor-icons/react'
