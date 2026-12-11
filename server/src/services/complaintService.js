import { createComplaint, transition, isOpen } from '../domain/complaint.js';

/** Atención al cliente: quejas ligadas a un pedido real. */
export class ComplaintService {
  constructor({ complaints, orders, clock = () => new Date() }) {
    this.complaints = complaints;
    this.orders = orders;
    this.clock = clock;
  }

  list() {
    const items = this.complaints.findAll().sort((a, b) => b.id.localeCompare(a.id));
    return {
      items,
      open: items.filter(isOpen).length,
      resolutionCostTotal: Math.round(items.reduce((s, c) => s + c.resolutionCost, 0) * 100) / 100,
    };
  }

  async open(input) {
    const complaint = createComplaint(input);
    const order = this.orders.getById(complaint.orderId); // lanza 404 si el pedido no existe
    return this.complaints.create({
      ...complaint,
      orderAmount: order.total,
      createdAt: this.clock().toISOString(),
    });
  }

  async changeStatus(id, status) {
    const updated = transition(this.complaints.getById(id), status);
    return this.complaints.update(id, { status: updated.status });
  }
}
