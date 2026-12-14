export default function FieldLabel({ children, required }) {
  return (
    <label className="label-md mb-1.5 block">
      {children}{required && <span className="ml-1 text-[#E89191]">*</span>}
    </label>
  )
}
