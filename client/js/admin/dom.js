/** Utilidades de DOM del panel. Solo se busca por atributos `data-*` y `name`, nunca por clases. */
const FLASH_DURATION_MS = 1500;
const FLASH_CLASS = 'fila--actualizada';
const LOW_STOCK_CLASS = 'fila--stock-bajo';

/** Elemento que debe existir: si falta, el error nombra el hook que el HTML no trae. */
export function requireElement(root, selector) {
  const element = root.querySelector(selector);
  if (!element) throw new Error(`Falta en el HTML el elemento ${selector}`);
  return element;
}

/** Nueva fila a partir de un `<template>` cuyo contenido es un `<tr>`. */
export function cloneFromTemplate(template) {
  const first = template.content.firstElementChild;
  if (!first) throw new Error('La plantilla está vacía');
  return first.cloneNode(true);
}

/** Escribe texto en las celdas `data-field="..."` de una fila. Los campos ausentes se ignoran. */
export function setFields(row, values) {
  for (const [field, value] of Object.entries(values)) {
    const cell = row.querySelector(`[data-field="${field}"]`);
    if (cell) cell.textContent = String(value);
  }
}

export function showError(container, message) {
  container.textContent = message;
  container.hidden = false;
}

export function clearError(container) {
  container.textContent = '';
  container.hidden = true;
}

/** Marca un formulario como ocupado y bloquea su botón de envío mientras dura `task`. */
export async function withBusyForm(form, task) {
  const submit = form.querySelector('[type="submit"]');
  form.setAttribute('aria-busy', 'true');
  if (submit) submit.disabled = true;
  try {
    return await task();
  } finally {
    form.removeAttribute('aria-busy');
    if (submit) submit.disabled = false;
  }
}

/** Resalta unos instantes una fila que cambió en vivo. */
export function flashRow(row) {
  row.classList.add(FLASH_CLASS);
  setTimeout(() => row.classList.remove(FLASH_CLASS), FLASH_DURATION_MS);
}

export function markLowStock(row, isLow) {
  row.classList.toggle(LOW_STOCK_CLASS, isLow);
}

/** Rellena un `<select>` con opciones si todavía no tiene ninguna con valor. */
export function fillSelectIfEmpty(select, values) {
  const hasOptions = [...select.options].some((option) => option.value !== '');
  if (hasOptions) return;
  const options = values.map((value) => new Option(value, value));
  select.append(...options);
}
