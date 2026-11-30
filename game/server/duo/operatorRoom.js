import { Lobby, Room } from '../../../game_ops/server/lobby.js';
import { validateC2S } from '../../../game_ops/shared/protocol.js';

const roomIntents = new Set([
  'room.rerollSetup', 'room.cancelReroll', 'room.loadout', 'room.ownership', 'room.diy', 'room.skins', 'room.card',
]);

// The upstream lobby validates operator settings against the same data as the match.
export function operatorRoom(match, seats) {
  const sessions = new Map(seats.map(seat => [seat.playerId, { playerId: seat.playerId, roomCode: 'DUO' }]));
  const lobby = new Lobby({ registry: { byId: id => sessions.get(id) }, getData: () => match.data });
  const room = new Room('DUO', 'coop', 'NORMAL', Date.now(), match.version);
  room.seats = seats;
  room.match = match;
  room.hostId = seats[0].playerId;
  lobby.rooms.set(room.code, room);
  lobby.dataFor = () => match.data;
  // The duo host publishes the room with its HTTP snapshots.
  lobby.broadcastState = () => {};
  return (playerId, msg) => {
    if (validateC2S(msg) !== null) return { error: 'BAD_MSG' };
    if (roomIntents.has(msg.t)) return lobby.handleMessage(sessions.get(playerId), msg);
    if (msg.t.startsWith('g.') && !msg.t.startsWith('g.test')) return match.handle(playerId, msg);
    return { error: 'BAD_MSG' };
  };
}
