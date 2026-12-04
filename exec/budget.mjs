import { randomUUID } from 'node:crypto';

const NANO = 1_000_000_000;

function toNano(usd) {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) {
    throw new TypeError(`Invalid USD amount: ${String(usd)}`);
  }
  const nano = Math.round(usd * NANO);
  if (!Number.isSafeInteger(nano)) {
    throw new RangeError(`USD amount exceeds safe integer precision: ${usd}`);
  }
  return nano;
}

function fromNano(nano) {
  return Number((nano / NANO).toFixed(9));
}

function formatNode(node) {
  const remainingNano = Math.max(0, node.cap_nano - node.spent_nano - node.reserved_nano);
  return {
    cap_usd: fromNano(node.cap_nano),
    spent_usd: fromNano(node.spent_nano),
    reserved_usd: fromNano(node.reserved_nano),
    remaining_usd: fromNano(remainingNano),
    over_cap: node.spent_nano > node.cap_nano,
  };
}

/**
 * Nested Budget & Resource Ledger: FleetBudget -> AgentBudget -> WorkPacketBudget.
 * Enforces reserve-before-dispatch, settle/release on completion, hard cap enforcement,
 * and strict unknown-spend blocking for paid dispatch.
 */
export class BudgetLedger {
  constructor() {
    this.fleets = new Map();
    this.reservations = new Map();
  }

  /**
   * Register or update a FleetBudget cap.
   * @param {string} fleet_id
   * @param {number} cap_usd
   */
  createFleet(fleet_id, cap_usd) {
    if (typeof fleet_id !== 'string' || !fleet_id) {
      throw new TypeError('fleet_id must be a non-empty string');
    }
    const cap_nano = toNano(cap_usd);
    const existing = this.fleets.get(fleet_id);
    if (existing) {
      existing.cap_nano = cap_nano;
      return this.getFleet(fleet_id);
    }
    this.fleets.set(fleet_id, {
      fleet_id,
      cap_nano,
      spent_nano: 0,
      reserved_nano: 0,
      agents: new Map(),
    });
    return this.getFleet(fleet_id);
  }

  /**
   * Register or update an AgentBudget under a FleetBudget.
   * @param {string} fleet_id
   * @param {string} agent_id
   * @param {number} cap_usd
   */
  createAgent(fleet_id, agent_id, cap_usd) {
    if (typeof agent_id !== 'string' || !agent_id) {
      throw new TypeError('agent_id must be a non-empty string');
    }
    const fleet = this.fleets.get(fleet_id);
    if (!fleet) {
      throw new Error(`Unknown fleet_id: ${fleet_id}`);
    }
    const cap_nano = toNano(cap_usd);
    const existing = fleet.agents.get(agent_id);
    if (existing) {
      existing.cap_nano = cap_nano;
      return this.getAgent(fleet_id, agent_id);
    }
    fleet.agents.set(agent_id, {
      fleet_id,
      agent_id,
      cap_nano,
      spent_nano: 0,
      reserved_nano: 0,
      packets: new Map(),
    });
    return this.getAgent(fleet_id, agent_id);
  }

  /**
   * Register or update a WorkPacketBudget under an AgentBudget.
   * @param {string} fleet_id
   * @param {string} agent_id
   * @param {string} packet_id
   * @param {number} cap_usd
   */
  createPacket(fleet_id, agent_id, packet_id, cap_usd) {
    if (typeof packet_id !== 'string' || !packet_id) {
      throw new TypeError('packet_id must be a non-empty string');
    }
    const fleet = this.fleets.get(fleet_id);
    if (!fleet) {
      throw new Error(`Unknown fleet_id: ${fleet_id}`);
    }
    const agent = fleet.agents.get(agent_id);
    if (!agent) {
      throw new Error(`Unknown agent_id: ${agent_id} in fleet ${fleet_id}`);
    }
    const cap_nano = toNano(cap_usd);
    const existing = agent.packets.get(packet_id);
    if (existing) {
      existing.cap_nano = cap_nano;
      return this.getPacket(fleet_id, agent_id, packet_id);
    }
    agent.packets.set(packet_id, {
      fleet_id,
      agent_id,
      packet_id,
      cap_nano,
      spent_nano: 0,
      reserved_nano: 0,
    });
    return this.getPacket(fleet_id, agent_id, packet_id);
  }

  getFleet(fleet_id) {
    const fleet = this.fleets.get(fleet_id);
    if (!fleet) return null;
    return {
      fleet_id: fleet.fleet_id,
      ...formatNode(fleet),
    };
  }

  getAgent(fleet_id, agent_id) {
    const agent = this.fleets.get(fleet_id)?.agents.get(agent_id);
    if (!agent) return null;
    return {
      fleet_id: agent.fleet_id,
      agent_id: agent.agent_id,
      ...formatNode(agent),
    };
  }

  getPacket(fleet_id, agent_id, packet_id) {
    const packet = this.fleets.get(fleet_id)?.agents.get(agent_id)?.packets.get(packet_id);
    if (!packet) return null;
    return {
      fleet_id: packet.fleet_id,
      agent_id: packet.agent_id,
      packet_id: packet.packet_id,
      ...formatNode(packet),
    };
  }

  /**
   * Reserve budget across Fleet -> Agent -> WorkPacket before dispatch.
   * Strictly blocks paid dispatch when estimated_cost_usd is null/unknown.
   * @param {{ reservation_id?: string, fleet_id: string, agent_id: string, packet_id: string, estimated_cost_usd: number|null, paid?: boolean }} params
   */
  reserve({
    reservation_id = randomUUID(),
    fleet_id,
    agent_id,
    packet_id,
    estimated_cost_usd,
    paid = true,
  }) {
    const now = new Date().toISOString();

    if (this.reservations.has(reservation_id)) {
      const existing = this.reservations.get(reservation_id);
      if (
        existing.fleet_id === fleet_id &&
        existing.agent_id === agent_id &&
        existing.packet_id === packet_id &&
        existing.state === 'reserved'
      ) {
        return {
          allowed: true,
          state: existing.state,
          reservation_id: existing.reservation_id,
          reservation: { ...existing },
        };
      }
      throw new Error(`Duplicate reservation_id: ${reservation_id}`);
    }

    // Strict unknown-spend blocking for paid dispatch.
    if (paid !== false) {
      if (
        estimated_cost_usd === null ||
        estimated_cost_usd === undefined ||
        typeof estimated_cost_usd !== 'number' ||
        !Number.isFinite(estimated_cost_usd) ||
        estimated_cost_usd < 0
      ) {
        const reservation = {
          reservation_id,
          fleet_id: String(fleet_id ?? ''),
          agent_id: String(agent_id ?? ''),
          packet_id: String(packet_id ?? ''),
          estimated_cost_usd: estimated_cost_usd === undefined ? null : estimated_cost_usd,
          state: 'blocked_unknown_spend',
          paid: true,
          reason: 'UNKNOWN_SPEND_BLOCKED: estimated_cost_usd is required for paid dispatch',
          created_at: now,
        };
        this.reservations.set(reservation_id, reservation);
        return {
          allowed: false,
          state: 'blocked_unknown_spend',
          reason: reservation.reason,
          reservation_id,
          reservation: { ...reservation },
        };
      }
    }

    const effectiveUsd =
      paid === false && (estimated_cost_usd === null || estimated_cost_usd === undefined)
        ? 0
        : estimated_cost_usd;

    let costNano;
    try {
      costNano = toNano(effectiveUsd);
    } catch (err) {
      const reservation = {
        reservation_id,
        fleet_id: String(fleet_id ?? ''),
        agent_id: String(agent_id ?? ''),
        packet_id: String(packet_id ?? ''),
        estimated_cost_usd: null,
        state: 'blocked_unknown_spend',
        paid: Boolean(paid),
        reason: err.message,
        created_at: now,
      };
      this.reservations.set(reservation_id, reservation);
      return {
        allowed: false,
        state: 'blocked_unknown_spend',
        reason: reservation.reason,
        reservation_id,
        reservation: { ...reservation },
      };
    }

    const fleet = this.fleets.get(fleet_id);
    const agent = fleet?.agents.get(agent_id);
    const packet = agent?.packets.get(packet_id);

    if (!fleet || !agent || !packet) {
      const missing = !fleet ? 'fleet' : !agent ? 'agent' : 'packet';
      const reason = `UNREGISTERED_BUDGET_SCOPE: missing ${missing} (${fleet_id}/${agent_id}/${packet_id})`;
      const reservation = {
        reservation_id,
        fleet_id: String(fleet_id ?? ''),
        agent_id: String(agent_id ?? ''),
        packet_id: String(packet_id ?? ''),
        estimated_cost_usd: fromNano(costNano),
        state: 'exceeded',
        paid: Boolean(paid),
        reason,
        created_at: now,
      };
      this.reservations.set(reservation_id, reservation);
      return {
        allowed: false,
        state: 'exceeded',
        level: missing,
        reason,
        reservation_id,
        reservation: { ...reservation },
      };
    }

    const packetRemaining = packet.cap_nano - packet.spent_nano - packet.reserved_nano;
    const agentRemaining = agent.cap_nano - agent.spent_nano - agent.reserved_nano;
    const fleetRemaining = fleet.cap_nano - fleet.spent_nano - fleet.reserved_nano;

    let exceededLevel = null;
    if (costNano > packetRemaining) exceededLevel = 'packet';
    else if (costNano > agentRemaining) exceededLevel = 'agent';
    else if (costNano > fleetRemaining) exceededLevel = 'fleet';

    if (exceededLevel) {
      const reason = `BUDGET_CAP_EXCEEDED: ${exceededLevel} budget exceeded for cost ${fromNano(costNano)} USD`;
      const reservation = {
        reservation_id,
        fleet_id,
        agent_id,
        packet_id,
        estimated_cost_usd: fromNano(costNano),
        state: 'exceeded',
        paid: Boolean(paid),
        reason,
        created_at: now,
      };
      this.reservations.set(reservation_id, reservation);
      return {
        allowed: false,
        state: 'exceeded',
        level: exceededLevel,
        reason,
        reservation_id,
        reservation: { ...reservation },
      };
    }

    // Reserve across all three levels atomically.
    packet.reserved_nano += costNano;
    agent.reserved_nano += costNano;
    fleet.reserved_nano += costNano;

    const reservation = {
      reservation_id,
      fleet_id,
      agent_id,
      packet_id,
      estimated_cost_usd: fromNano(costNano),
      _reserved_nano: costNano,
      state: 'reserved',
      paid: Boolean(paid),
      reason: null,
      created_at: now,
    };
    this.reservations.set(reservation_id, reservation);

    return {
      allowed: true,
      state: 'reserved',
      reservation_id,
      fleet_id,
      agent_id,
      packet_id,
      estimated_cost_usd: reservation.estimated_cost_usd,
      reservation: this._publicReservation(reservation),
    };
  }

  /**
   * Settle a reserved budget item with actual spend on completion.
   * @param {string} reservation_id
   * @param {number} actual_cost_usd
   */
  settle(reservation_id, actual_cost_usd) {
    const res = this.reservations.get(reservation_id);
    if (!res) {
      throw new Error(`Unknown reservation_id: ${reservation_id}`);
    }
    if (res.state !== 'reserved') {
      throw new Error(`Cannot settle reservation ${reservation_id} in state '${res.state}'`);
    }
    const actualNano = toNano(actual_cost_usd);
    const fleet = this.fleets.get(res.fleet_id);
    const agent = fleet.agents.get(res.agent_id);
    const packet = agent.packets.get(res.packet_id);

    const reservedNano = res._reserved_nano;
    packet.reserved_nano -= reservedNano;
    agent.reserved_nano -= reservedNano;
    fleet.reserved_nano -= reservedNano;

    packet.spent_nano += actualNano;
    agent.spent_nano += actualNano;
    fleet.spent_nano += actualNano;

    const overCap =
      packet.spent_nano > packet.cap_nano ||
      agent.spent_nano > agent.cap_nano ||
      fleet.spent_nano > fleet.cap_nano;

    res.actual_cost_usd = fromNano(actualNano);
    res.state = overCap ? 'exceeded' : 'settled';
    res.settled_at = new Date().toISOString();

    return {
      ok: !overCap,
      state: res.state,
      reservation_id,
      actual_cost_usd: res.actual_cost_usd,
      reservation: this._publicReservation(res),
    };
  }

  /**
   * Release an unused reservation back into available headroom.
   * @param {string} reservation_id
   */
  release(reservation_id) {
    const res = this.reservations.get(reservation_id);
    if (!res) {
      throw new Error(`Unknown reservation_id: ${reservation_id}`);
    }
    if (res.state !== 'reserved') {
      throw new Error(`Cannot release reservation ${reservation_id} in state '${res.state}'`);
    }
    const fleet = this.fleets.get(res.fleet_id);
    const agent = fleet.agents.get(res.agent_id);
    const packet = agent.packets.get(res.packet_id);

    const reservedNano = res._reserved_nano;
    packet.reserved_nano -= reservedNano;
    agent.reserved_nano -= reservedNano;
    fleet.reserved_nano -= reservedNano;

    res.state = 'released';
    res.released_at = new Date().toISOString();

    return {
      ok: true,
      state: 'released',
      reservation_id,
      reservation: this._publicReservation(res),
    };
  }

  _publicReservation(res) {
    const { _reserved_nano, ...pub } = res;
    return { ...pub };
  }

  snapshot() {
    const fleets = {};
    for (const [fId, fleet] of this.fleets.entries()) {
      const agents = {};
      for (const [aId, agent] of fleet.agents.entries()) {
        const packets = {};
        for (const [pId, packet] of agent.packets.entries()) {
          packets[pId] = {
            packet_id: pId,
            ...formatNode(packet),
          };
        }
        agents[aId] = {
          agent_id: aId,
          ...formatNode(agent),
          packets,
        };
      }
      fleets[fId] = {
        fleet_id: fId,
        ...formatNode(fleet),
        agents,
      };
    }
    return {
      fleets,
      reservations: [...this.reservations.values()].map((r) => this._publicReservation(r)),
    };
  }
}
