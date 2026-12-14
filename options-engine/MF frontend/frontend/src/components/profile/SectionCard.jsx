import { Panel, Button, LoadingOverlay } from '../ui'

/**
 * Editable panel shell: shows a section title + Edit affordance, then swaps the
 * body for an inline form with Cancel/Save. Keeps every profile section visually
 * identical and the edit lifecycle in one place.
 */
export default function SectionCard({
  title,
  subtitle,
  editing,
  onEdit,
  onCancel,
  onSave,
  saving = false,
  canSave = true,
  children,
  footer,
}) {
  return (
    <div className="relative">
      <Panel
        title={title}
        subtitle={subtitle}
        action={
          editing ? (
            <div className="flex items-center gap-2">
              <Button variant="subtle" onClick={onCancel} disabled={saving}>
                Cancel
              </Button>
              <Button variant="primary" onClick={onSave} disabled={saving || !canSave}>
                Save
              </Button>
            </div>
          ) : (
            <Button variant="ghost" onClick={onEdit}>
              Edit
            </Button>
          )
        }
        className="animate-fade-in"
      >
        {children}
        {footer}
      </Panel>
      <LoadingOverlay show={saving} label="Saving…" />
    </div>
  )
}
