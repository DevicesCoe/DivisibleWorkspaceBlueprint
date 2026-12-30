export function setDropdownOptions(field, options, value = '') {
  const prompt = new Option('Select an option', '', true, true);
  const divider = new Option('\u00a0', '');
  prompt.disabled = divider.disabled = true;
  divider.setAttribute('aria-hidden', 'true');
  field.replaceChildren(prompt, divider, ...options.map((option) => {
    const [id, text, disabled = false] = Array.isArray(option) ? option : [option, option];
    const item = new Option(text, id);
    item.disabled = disabled;
    return item;
  }));
  field.value = value;
  if (field.selectedIndex === -1) field.selectedIndex = 0;
}
