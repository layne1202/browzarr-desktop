export function updateMetadataDescription(
  meta: Record<string, string | number | boolean | string[]>,
  containerId: string,
  nameId: string,
  unitsId: string,
) {
  const cDescription = document.getElementById(containerId);
  const cName = document.getElementById(nameId);
  const cUnits = document.getElementById(unitsId);

  if (cDescription && Object.keys(meta).length > 0) {
    // Build DOM safely with textContent to eliminate XSS from untrusted NetCDF attributes
    cDescription.textContent = '';

    const header = document.createElement('strong');
    header.className = 'metadata-header';
    header.textContent = 'Metadata';
    cDescription.appendChild(header);

    const contentDiv = document.createElement('div');
    contentDiv.className = 'metadata-content';

    const entries = Object.entries(meta);
    entries.forEach(([key, value], idx) => {
      if (cName && key === 'name') {
        cName.textContent = String(value);
      }
      if (cUnits && key === 'units') {
        cUnits.textContent = String(value);
      }
      const keyEl = document.createElement('strong');
      keyEl.textContent = String(key);
      contentDiv.appendChild(keyEl);

      const formatted = Array.isArray(value) ? `[${value.map(String).join(', ')}]` : String(value);
      contentDiv.appendChild(document.createTextNode(`: ${formatted}`));

      if (idx < entries.length - 1) {
        contentDiv.appendChild(document.createElement('br'));
      }
    });

    cDescription.appendChild(contentDiv);
  }
  return () => {};
}
