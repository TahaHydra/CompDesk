/** Follows the label of a field that must be filled in. Screen readers hear it from the field itself. */
export function RequiredMark() {
    return <span className="ml-1 text-destructive" aria-hidden="true">*</span>;
}
