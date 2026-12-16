import { adminApi } from './adminApi.js';
import { requireElement, setFields } from './dom.js';
import { formatDateTime } from './formatters.js';
import { createKeyedRows } from './keyedRows.js';
import { createFormDialog } from './formDialog.js';
import { roleLabel } from './roles.js';
import { NO_VALUE } from './orderLabels.js';

const SELF_NOTE = 'No puedes cambiar tu propio rol ni desactivarte; pídeselo a otro Dueño';

/** Vista Usuarios (solo Dueño): tabla, alta, activar o desactivar, cambio de rol y restablecer contraseña. */
export function mountUsersView(root, { toast, confirmAction, currentUserId }) {
  const view = requireElement(root, '[data-admin-view="usuarios"]');
  const body = requireElement(view, '[data-admin-users-body]');
  const template = requireElement(view, 'template[data-admin-user-row]');
  const emptyState = requireElement(view, '[data-admin-empty="usuarios"]');
  const builtInName = requireElement(view, '[data-admin-builtin-owner]');
  const newButton = requireElement(view, '[data-action="user-new"]');

  let users = new Map();

  const fillRow = (row, user) => {
    row.dataset.id = user.id;
    const isSelf = user.id === currentUserId;
    setFields(row, {
      username: user.username,
      displayName: user.displayName,
      status: user.active ? 'Activo' : 'Inactivo',
      lastLoginAt: user.lastLoginAt ? formatDateTime(user.lastLoginAt) : NO_VALUE,
    });
    requireElement(row, '[data-field="status"]').dataset.state = user.active ? 'activo' : 'inactivo';

    const roleSelect = requireElement(row, '[data-admin-user-role]');
    roleSelect.value = user.role;
    roleSelect.disabled = isSelf;
    roleSelect.setAttribute('aria-label', `Rol de ${user.username}`);

    const toggle = requireElement(row, '[data-action="user-toggle"]');
    toggle.textContent = user.active ? 'Desactivar' : 'Activar';
    toggle.disabled = isSelf;
    toggle.setAttribute('aria-label', `${toggle.textContent} a ${user.username}`);
    const reset = requireElement(row, '[data-action="user-reset"]');
    reset.disabled = isSelf;
    reset.setAttribute('aria-label', `Restablecer la contraseña de ${user.username}`);
    for (const control of [roleSelect, toggle, reset]) {
      if (isSelf) control.title = SELF_NOTE;
      else control.removeAttribute('title');
    }
  };
  const table = createKeyedRows({ body, template, keyOf: (user) => user.id, fill: fillRow });

  const repaint = () => {
    const items = [...users.values()];
    table.sync(items);
    emptyState.hidden = items.length > 0;
  };

  const upsert = (user) => {
    users = new Map(users).set(user.id, user);
    repaint();
  };

  const createDialog = createFormDialog(root, {
    dialogSelector: '[data-admin-user-dialog]',
    formSelector: '[data-admin-user-form]',
    focusField: 'username',
    submit: async (values) => {
      const created = await adminApi.createUser({
        username: values.username.trim(), displayName: values.displayName.trim(), role: values.role, password: values.password,
      });
      upsert(created);
      toast(`Usuario ${created.username} creado`);
    },
  });

  let resetting = null;
  const summary = requireElement(root, '[data-admin-user-reset-summary]');
  const resetDialog = createFormDialog(root, {
    dialogSelector: '[data-admin-user-reset-dialog]',
    formSelector: '[data-admin-user-reset-form]',
    focusField: 'password',
    submit: async (values) => {
      const updated = await adminApi.updateUser(resetting.id, { password: values.password });
      upsert(updated);
      toast(`Contraseña de ${updated.username} restablecida; sus sesiones se cerraron`);
    },
  });

  const change = async (user, changes, message) => {
    const updated = await adminApi.updateUser(user.id, changes);
    upsert(updated);
    toast(message(updated));
  };

  const ACTIONS = {
    'user-toggle': async (user) => {
      if (user.active) {
        const confirmed = await confirmAction(`¿Desactivar a ${user.username}? Sus sesiones abiertas se cierran de inmediato y no podrá entrar.`);
        if (!confirmed) return;
      }
      await change(user, { active: !user.active }, (updated) => `${updated.username} ${updated.active ? 'activado' : 'desactivado'}`);
    },
    'user-reset': (user) => {
      resetting = user;
      summary.textContent = `${user.username} · ${user.displayName}`;
      resetDialog.open();
    },
  };

  const reportFailure = (what, id, error) => {
    console.error(`Falló ${what} sobre ${id}:`, error);
    toast(error.message, { error: true });
  };

  body.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    const handler = button && ACTIONS[button.dataset.action];
    const user = users.get(button?.closest('[data-id]')?.dataset.id);
    if (!handler || !user) return;
    try {
      await handler(user);
    } catch (error) {
      reportFailure(button.dataset.action, user.id, error);
    }
  });

  body.addEventListener('change', async (event) => {
    const select = event.target.closest('[data-admin-user-role]');
    const user = users.get(select?.closest('[data-id]')?.dataset.id);
    if (!select || !user) return;
    try {
      await change(user, { role: select.value }, (updated) => `${updated.username} ahora es ${roleLabel(updated.role)}; sus sesiones se cerraron`);
    } catch (error) {
      select.value = user.role;
      reportFailure('el cambio de rol', user.id, error);
    }
  });

  newButton.addEventListener('click', () => createDialog.open());

  return {
    async reload() {
      try {
        const { items, builtInOwner } = await adminApi.users();
        users = new Map(items.map((user) => [user.id, user]));
        builtInName.textContent = builtInOwner?.username ?? NO_VALUE;
        repaint();
      } catch (error) {
        console.error('No se pudieron cargar los usuarios:', error);
        toast(error.message, { error: true });
      }
    },
  };
}
