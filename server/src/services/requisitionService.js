import {
  needsRestock, restockLine, requestLine, summarize, byPriority,
  createCustomerRequest, REQUEST_STATUS,
} from '../domain/requisition.js';
import { ValidationError } from '../domain/errors.js';

/** Requisa diaria: lo que falta en almacén más lo que los clientes pidieron y no tenemos. */
export class RequisitionService {
  constructor({ parts, requests, clock = () => new Date() }) {
    this.parts = parts;
    this.requests = requests;
    this.clock = clock;
  }

  today() {
    const now = this.clock();
    const fromStock = this.parts.findAll().filter(needsRestock).map(restockLine);
    const fromCustomers = this.requests.findAll()
      .filter((r) => r.status === REQUEST_STATUS.PENDING)
      .map(requestLine);
    const lines = [...fromStock, ...fromCustomers].sort(byPriority);
    return {
      code: `RQ-${localDateCode(now)}`,
      date: now.toISOString(),
      lines,
      totals: summarize(lines),
    };
  }

  listRequests() { return this.requests.findAll(); }

  async addRequest(input) {
    const request = createCustomerRequest(input);
    return this.requests.create({ ...request, createdAt: this.clock().toISOString() });
  }

  async updateRequestStatus(id, status) {
    if (!Object.values(REQUEST_STATUS).includes(status)) {
      throw new ValidationError(`Estado desconocido: ${status}`);
    }
    return this.requests.update(id, { status });
  }
}

/** AAAAMMDD en la hora local del almacén (no en UTC). */
function localDateCode(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}
