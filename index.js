const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const {
  rooms,
  createRoom,
  createBotRoom,
  joinRoom,
  startGame,
  playCard,
  catchCheater,
  playerPass,
  playerTake,
  removePlayer,
  getPublicRooms,
  serializeRoomForPlayer,
} = require('./roomManager');
const { chooseBotAction } = require('./botAI');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: 5e6,
});

app.get('/', (req, res) => {
  res.send('Durak Server is running');
});

function broadcastPublicRooms() {
  io.emit('rooms_list', getPublicRooms());
}

function broadcastRoom(room) {
  if (!room) return;
  for (const player of room.players) {
    if (!player.isBot) {
      io.to(player.id).emit('room_update', serializeRoomForPlayer(room, player.id));
    }
  }
  broadcastPublicRooms();
  scheduleBotTurn(room);
}

function scheduleBotTurn(room) {
  if (!room || !room.isBotGame || room.status !== 'playing') return;
  const botPlayer = room.players.find((p) => p.isBot);
  if (!botPlayer || botPlayer.isOut) return;

  const action = chooseBotAction(room, botPlayer);
  if (!action) return;

  setTimeout(() => {
    const currentRoom = rooms.get(room.code);
    if (!currentRoom || currentRoom.status !== 'playing') return;

    const freshAction = chooseBotAction(currentRoom, botPlayer);
    if (!freshAction) return;

    let res = null;
    if (freshAction.type === 'play') {
      res = playCard(currentRoom.code, botPlayer.id, freshAction.cardId, freshAction.targetPairIndex);
    } else if (freshAction.type === 'take') {
      res = playerTake(currentRoom.code, botPlayer.id);
    } else if (freshAction.type === 'pass') {
      res = playerPass(currentRoom.code, botPlayer.id);
    }

    if (res && res.room) {
      broadcastRoom(res.room);
    }
  }, 700);
}

io.on('connection', (socket) => {
  socket.emit('rooms_list', getPublicRooms());

  socket.on('get_rooms', (cb) => {
    if (cb) cb(getPublicRooms());
  });

  socket.on('create_room', ({ name, options }, cb) => {
    const cleanName = String(name || 'Игрок').trim().slice(0, 16);
    const room = createRoom(socket.id, cleanName, options || {});
    socket.join(room.code);
    if (cb) cb({ ok: true, code: room.code });
    broadcastRoom(room);
  });

  socket.on('create_bot_room', ({ name, options, difficulty }, cb) => {
    const cleanName = String(name || 'Игрок').trim().slice(0, 16);
    const res = createBotRoom(socket.id, cleanName, options || {}, difficulty);
    if (res.error) {
      if (cb) cb({ ok: false, error: res.error });
      return;
    }
    socket.join(res.room.code);
    if (cb) cb({ ok: true, code: res.room.code });
    broadcastRoom(res.room);
  });

  socket.on('join_room', ({ code, name }, cb) => {
    const cleanName = String(name || 'Игрок').trim().slice(0, 16);
    const res = joinRoom(code, socket.id, cleanName);
    if (res.error) {
      if (cb) cb({ ok: false, error: res.error });
      return;
    }
    socket.join(res.room.code);
    if (cb) cb({ ok: true, code: res.room.code });
    broadcastRoom(res.room);
  });

  socket.on('start_game', ({ code }, cb) => {
    const res = startGame(code, socket.id);
    if (res.error) {
      if (cb) cb({ ok: false, error: res.error });
      return;
    }
    if (cb) cb({ ok: true });
    broadcastRoom(res.room);
  });

  socket.on('play_card', ({ code, cardId, targetPairIndex }, cb) => {
    const res = playCard(code, socket.id, cardId, targetPairIndex);
    if (res.error) {
      if (cb) cb({ ok: false, error: res.error });
      return;
    }
    if (cb) cb({ ok: true });
    broadcastRoom(res.room);
  });

  socket.on('catch_cheater', ({ code }, cb) => {
    const res = catchCheater(code, socket.id);
    if (res.error) {
      if (cb) cb({ ok: false, error: res.error });
      return;
    }
    if (cb) cb({ ok: true, caught: res.caught, message: res.message });
    io.to(code).emit('chat_message', {
      id: `${Date.now()}_sys`,
      senderId: 'system',
      senderName: 'Судья',
      type: 'text',
      text: res.message,
      timestamp: Date.now(),
    });
    broadcastRoom(res.room);
  });

  socket.on('pass_turn', ({ code }, cb) => {
    const res = playerPass(code, socket.id);
    if (res.error) {
      if (cb) cb({ ok: false, error: res.error });
      return;
    }
    if (cb) cb({ ok: true });
    broadcastRoom(res.room);
  });

  socket.on('take_cards', ({ code }, cb) => {
    const res = playerTake(code, socket.id);
    if (res.error) {
      if (cb) cb({ ok: false, error: res.error });
      return;
    }
    if (cb) cb({ ok: true });
    broadcastRoom(res.room);
  });

  socket.on('send_message', ({ code, text }) => {
    const room = rooms.get(code);
    if (!room) return;
    const sender = room.players.find((p) => p.id === socket.id);
    if (!sender) return;

    const cleanText = String(text || '').trim().slice(0, 300);
    if (!cleanText) return;

    io.to(code).emit('chat_message', {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      senderId: socket.id,
      senderName: sender.name,
      type: 'text',
      text: cleanText,
      timestamp: Date.now(),
    });
  });

  socket.on('send_voice', ({ code, audioBase64, durationSec }) => {
    const room = rooms.get(code);
    if (!room || !audioBase64) return;
    const sender = room.players.find((p) => p.id === socket.id);
    if (!sender) return;

    io.to(code).emit('chat_message', {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      senderId: socket.id,
      senderName: sender.name,
      type: 'voice',
      audioBase64,
      durationSec: Number(durationSec) || 1,
      timestamp: Date.now(),
    });
  });

  socket.on('disconnect', () => {
    const room = removePlayer(socket.id);
    if (room) {
      broadcastRoom(room);
    } else {
      broadcastPublicRooms();
    }
  });
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.status !== 'playing' || !room.turnDeadline) continue;
    if (now < room.turnDeadline) continue;

    const defender = room.players[room.defenderIdx];
    const attacker = room.players[room.attackerIdx];
    const allBeaten = room.table.every((p) => p.defense !== null);

    let res = null;
    if (room.table.length === 0 && attacker && attacker.hand.length > 0) {
      res = playCard(room.code, attacker.id, attacker.hand[0].id, null);
    } else if (!allBeaten && !room.defenderTaking && defender) {
      res = playerTake(room.code, defender.id);
    } else {
      const thrower = room.players.find(
        (p, idx) => !p.isOut && idx !== room.defenderIdx && !room.passedIds.has(p.id)
      );
      if (thrower) {
        res = playerPass(room.code, thrower.id);
      }
    }

    room.turnDeadline = Date.now() + 60000;
    if (res && res.room) {
      broadcastRoom(res.room);
    }
  }
}, 1000);
 
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Сервер Дурака запущен на порту ${PORT}`);
});
