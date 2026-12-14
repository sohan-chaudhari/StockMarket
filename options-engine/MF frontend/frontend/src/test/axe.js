import axe from 'axe-core'

/**
 * The rendered accessibility gate (UX-006…037 follow-up).
 *
 * Until now the accessibility findings were established **from source**, so contrast, focus order and
 * screen-reader-relevant semantics could only be *inferred*. This runs axe-core — the same engine the
 * industry gate uses — against a rendered DOM, pinned to **WCAG 2.2 A + AA**.
 *
 * Two rules are disabled, and the reason is stated rather than hidden: **jsdom has no layout engine**,
 * so axe cannot compute rendered colour contrast or target geometry and would report them as
 * `incomplete`, not as passes. Those two are covered by the rendered-browser pass described in
 * `docs/18_Production/UX_Behaviour_Specification.md`; everything else axe can decide here, it decides.
 */
const DISABLED_FOR_JSDOM = {
  'color-contrast': { enabled: false },
  'target-size': { enabled: false },
}

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

/** Run axe over a container. Returns the violations (an empty array is a pass). */
export async function axeViolations(container) {
  const results = await axe.run(container, {
    runOnly: { type: 'tag', values: WCAG_TAGS },
    rules: DISABLED_FOR_JSDOM,
  })
  return results.violations
}

/** A readable one-line summary of a violation, for a test failure message. */
export function describeViolation(v) {
  const targets = v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')
  return `${v.id} (${v.impact}): ${v.help} → ${targets}`
}
