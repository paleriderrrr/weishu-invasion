import { Lobby, Room } from '../../../game_ops/server/lobby.js';
import { validateC2S } from '../../../game_ops/shared/protocol.js';

const roomIntents = new Set([
  'room.rerollSetup', 'room.cancelReroll', 'room.loadout', 'room.ownership', 'room.diy', 'room.skins', 'room.card',
]);

// The upstream lobby validates operator settings against the same data as the match.
export function operatorRoom(data, version, seats, profiles) {
  const sessions = new Map(seats.map(seat => [seat.playerId, { playerId: seat.playerId, roomCode: 'DUO' }]));
  const lobby = new Lobby({ registry: { byId: id => sessions.get(id) }, getData: () => data });
  const room = new Room('DUO', 'coop', 'NORMAL', Date.now(), version);
  room.seats = seats;
  room.hostId = seats[0].playerId;
  lobby.rooms.set(room.code, room);
  lobby.dataFor = () => data;
  // The duo host publishes the room with its HTTP snapshots.
  lobby.broadcastState = () => {};
  for (const seat of seats) {
    const prefs = profiles.get(seat);
    for (const t of ['room.ownership', 'room.diy', 'room.loadout', 'room.skins', 'room.card']) {
      if (!prefs?.[t] || seat.isBot) continue;
      const msg = { ...prefs[t], t };
      if (validateC2S(msg) === null) lobby.handleMessage(sessions.get(seat.playerId), msg);
    }
  }
  return { room, handle(playerId, msg) {
    if (validateC2S(msg) !== null) return { error: 'BAD_MSG' };
    if (roomIntents.has(msg.t)) return lobby.handleMessage(sessions.get(playerId), msg);
    if (msg.t.startsWith('g.') && !msg.t.startsWith('g.test')) return room.match.handle(playerId, msg);
    return { error: 'BAD_MSG' };
  } };
}
