/** Goal type vocabulary shared by the add/edit form and the goal cards. */
export const GOAL_TYPES = [
  { value: 'RETIREMENT', label: 'Retirement' },
  { value: 'EDUCATION', label: 'Education' },
  { value: 'HOME_PURCHASE', label: 'Home Purchase' },
  { value: 'EMERGENCY_FUND', label: 'Emergency Fund' },
  { value: 'WEALTH', label: 'Wealth' },
  { value: 'CUSTOM', label: 'Custom' },
]

export function goalTypeLabel(value) {
  return GOAL_TYPES.find((t) => t.value === value)?.label || value || '—'
}
