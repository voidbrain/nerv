/** Whether the owner is in a field outside the terminals. */
export function typingElsewhere(): boolean {
  const at = document.activeElement;
  return !!at?.matches('input, textarea, select, [contenteditable="true"]') && !at.closest('[data-testid="tm-screen"]');
}
