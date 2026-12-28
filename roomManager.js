const {
  createDeck,
  canBeat,
  canThrowIn,
  canTransfer,
  getMaxTableCards,
  sortHand,
  findFirstAttacker,
  refillHands,
} = require('./gameEngine');

const rooms = new Map();

const BOT_NAMES = {
  easy: 'Бот (Новичок)',
  medium: 'Бот (Игрок)',
  hard: 'Бот (Мастер)',
};

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function normalizeOptions(opts = {}) {
  const deckSize = [24, 36, 52].includes(Number(opts.deckSize)) ? Number(opts.deckSize) : 36;
  const rawMax = Number(opts.maxPlayers);
  const maxPlayers = rawMax >= 2 && rawMax <= 6 ? rawMax : 4;
  const bet = Math.max(0, Number(opts.bet) || 0);

  return {
    deckSize,
    maxPlayers,
    bet,
    isPrivate: opts.isPrivate !== undefined ? Boolean(opts.isPrivate) : true,
    isTransferMode: Boolean(opts.isTransferMode),
    withCheating: Boolean(opts.withCheating),
    neighborsOnly: Boolean(opts.neighborsOnly),
    allowDraw: opts.allowDraw !== undefined ? Boolean(opts.allowDraw) : true,
  };
}

function createRoom(hostSocketId, hostName, options = {}) {
  const code = generateRoomCode();
  const norm = normalizeOptions(options);

  const room = {
    code,
    hostId: hostSocketId,
    ...norm,
    isBotGame: false,
    botDifficulty: null,
    status: 'waiting',
    players: [
      {
        id: hostSocketId,
        name: hostName,
        hand: [],
        isOut: false,
        isBot: false,
      },
    ],
    deck: [],
    trumpCard: null,
    trumpSuit: null,
    table: [],
    attackerIdx: 0,
    defenderIdx: 1,
    passedIds: new Set(),
    defenderTaking: false,
    isFirstDiscard: true,
    cheatLog: [],
    loserId: null,
    isDraw: false,
  };
  rooms.set(code, room);
  return room;
}

function createBotRoom(hostSocketId, hostName, options = {}, difficulty = 'medium') {
  const room = createRoom(hostSocketId, hostName, {
    ...options,
    maxPlayers: 2,
    isPrivate: true,
    withCheating: false,
  });
  const validDiff = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'medium';
  room.isBotGame = true;
  room.botDifficulty = validDiff;
  room.players.push({
    id: `bot_${room.code}`,
    name: BOT_NAMES[validDiff],
    hand: [],
    isOut: false,
    isBot: true,
  });
  const res = startGame(room.code, hostSocketId);
  if (res.error) {
    rooms.delete(room.code);
    return { error: res.error };
  }
  return { room };
}

function joinRoom(code, socketId, playerName) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const room = rooms.get(cleanCode);
  if (!room) return { error: 'Комната не найдена' };
  if (room.isBotGame) return { error: 'Это одиночная игра с ботом' };
  if (room.status !== 'waiting') return { error: 'Партия уже идёт' };
  if (room.players.length >= room.maxPlayers) {
    return { error: `В комнате максимум ${room.maxPlayers} игроков` };
  }

  const existing = room.players.find((p) => p.id === socketId);
  if (!existing) {
    room.players.push({
      id: socketId,
      name: playerName,
      hand: [],
      isOut: false,
      isBot: false,
    });
  }
  return { room };
}
function getNextActiveIndex(players, fromIdx) {
  const total = players.length;
  for (let step = 1; step <= total; step++) {
    const idx = (fromIdx + step) % total;
    if (!players[idx].isOut) return idx;
  }
  return fromIdx;
}

function getPrevActiveIndex(players, fromIdx) {
  const total = players.length;
  for (let step = 1; step <= total; step++) {
    const idx = (fromIdx - step + total) % total;
    if (!players[idx].isOut) return idx;
  }
  return fromIdx;
}

function isNeighborOfDefender(room, playerIdx) {
  if (!room.neighborsOnly) return true;
  const leftIdx = getPrevActiveIndex(room.players, room.defenderIdx);
  const rightIdx = getNextActiveIndex(room.players, room.defenderIdx);
  return playerIdx === leftIdx || playerIdx === rightIdx;
}

function startGame(code, requesterId) {
  const room = rooms.get(code);
  if (!room) return { error: 'Комната не найдена' };
  if (room.hostId !== requesterId) return { error: 'Только создатель может начать игру' };
  if (room.players.length < 2) return { error: 'Нужно минимум 2 игрока' };

  const requiredCards = room.players.length * 6;
  if (requiredCards > room.deckSize) {
    return {
      error: `Не хватает карт в колоде (${room.deckSize} карт на ${room.players.length} игроков, нужно минимум ${requiredCards})`,
    };
  }

  room.deck = createDeck(room.deckSize);
  room.trumpCard = room.deck[0];
  room.trumpSuit = room.trumpCard.suit;
  room.table = [];
  room.passedIds = new Set();
  room.defenderTaking = false;
  room.isFirstDiscard = true;
  room.cheatLog = [];
  room.loserId = null;
  room.isDraw = false;
  room.status = 'playing';
  room.turnDeadline = Date.now() + 60000;


  for (const player of room.players) {
    player.isOut = false;
    player.hand = [];
    for (let i = 0; i < 6; i++) {
      if (room.deck.length > 0) {
        player.hand.push(room.deck.pop());
      }
    }
    player.hand = sortHand(player.hand, room.trumpSuit);
  }

  room.attackerIdx = findFirstAttacker(room.players, room.trumpSuit);
  room.defenderIdx = getNextActiveIndex(room.players, room.attackerIdx);
  return { room };
}

function checkGameEnd(room) {
  if (room.deck.length > 0) return false;

  const justFinished = [];
  for (const p of room.players) {
    if (!p.isOut && p.hand.length === 0) {
      p.isOut = true;
      justFinished.push(p);
    }
  }

  const active = room.players.filter((p) => !p.isOut);
  if (active.length === 1) {
    room.status = 'finished';
    room.loserId = active[0].id;
    room.isDraw = false;
    return true;
  }

  if (active.length === 0) {
    room.status = 'finished';
    if (room.allowDraw) {
      room.loserId = null;
      room.isDraw = true;
    } else {
      // В режиме "Классика" без ничьей дураком остаётся отбивающийся в последнем раунде
      const lastDef = room.players[room.defenderIdx];
      room.loserId = lastDef ? lastDef.id : null;
      room.isDraw = false;
    }
    return true;
  }

  return false;
}

function finishTurn(room, tookCards) {
  const defender = room.players[room.defenderIdx];
  if (tookCards) {
    for (const pair of room.table) {
      defender.hand.push(pair.attack);
      if (pair.defense) defender.hand.push(pair.defense);
    }
  }

  room.table = [];
  room.passedIds = new Set();
  room.defenderTaking = false;
  room.isFirstDiscard = false;
  room.cheatLog = [];

  refillHands(room);
  room.turnDeadline = Date.now() + 60000;
  if (checkGameEnd(room)) return;

  if (tookCards) {
    room.attackerIdx = getNextActiveIndex(room.players, room.defenderIdx);
  } else {
    room.attackerIdx = room.players[room.defenderIdx].isOut
      ? getNextActiveIndex(room.players, room.defenderIdx)
      : room.defenderIdx;
  }
  room.defenderIdx = getNextActiveIndex(room.players, room.attackerIdx);
}
function playCard(code, socketId, cardId, targetPairIndex = null) {
  const room = rooms.get(code);
  if (!room || room.status !== 'playing') return { error: 'Игра не активна' };

  const playerIdx = room.players.findIndex((p) => p.id === socketId);
  if (playerIdx === -1) return { error: 'Игрок не найден' };

  const player = room.players[playerIdx];
  const cardIdx = player.hand.findIndex((c) => c.id === cardId);
  if (cardIdx === -1) return { error: 'Карта не найдена в руке' };

  const card = player.hand[cardIdx];
  const isDefender = playerIdx === room.defenderIdx;
  const defender = room.players[room.defenderIdx];

  // Защита или перевод
  if (isDefender && !room.defenderTaking) {
    const nextDefIdx = getNextActiveIndex(room.players, room.defenderIdx);
    const nextDef = room.players[nextDefIdx];
    const wantsTransfer = targetPairIndex === -1;

    if (wantsTransfer) {
      const validTransfer = canTransfer(
        card,
        room.table,
        room.isTransferMode,
        nextDef.hand.length
      );
      if (!validTransfer && !room.withCheating) {
        return { error: 'Эту карту нельзя перевести' };
      }
      if (!room.isTransferMode) {
        return { error: 'В этой комнате перевод запрещён' };
      }
      if (!validTransfer && room.withCheating) {
        room.cheatLog.push({ cheaterId: socketId, reason: 'Неверный перевод' });
      }
      player.hand.splice(cardIdx, 1);
      room.table.push({ attack: card, defense: null });
      room.passedIds = new Set();
      room.attackerIdx = room.defenderIdx;
      room.defenderIdx = nextDefIdx;
      checkGameEnd(room);
      room.turnDeadline = Date.now() + 60000;
      return { room };
    }

    const pairIdx =
      targetPairIndex !== null && targetPairIndex >= 0
        ? targetPairIndex
        : room.table.findIndex((p) => !p.defense);

    const pair = room.table[pairIdx];
    if (!pair || pair.defense) return { error: 'Нет карты для отбоя' };

    const validBeat = canBeat(pair.attack, card, room.trumpSuit);
    if (!validBeat) {
      if (!room.withCheating) {
        return { error: 'Этой картой нельзя побить' };
      }
      room.cheatLog.push({ cheaterId: socketId, reason: 'Побил не по правилам' });
    }

    player.hand.splice(cardIdx, 1);
    pair.defense = card;
    room.passedIds = new Set();
    checkGameEnd(room);
    room.turnDeadline = Date.now() + 60000;
    return { room };
  }

  // Атака и подкидывание
  if (!isDefender) {
    if (room.table.length === 0 && playerIdx !== room.attackerIdx) {
      return { error: 'Сейчас не ваш первый ход' };
    }
    if (!isNeighborOfDefender(room, playerIdx)) {
      return { error: 'Подкидывать могут только соседи отбивающегося' };
    }

    const maxCards = getMaxTableCards(room.isFirstDiscard);
    const unbeatCount = room.table.filter((p) => !p.defense).length;
    if (room.table.length >= maxCards || unbeatCount >= defender.hand.length) {
      return { error: `Максимум ${maxCards} карт за этот отбой` };
    }

    const validThrow = canThrowIn(
      card,
      room.table,
      defender.hand.length,
      room.isFirstDiscard
    );
    if (!validThrow) {
      if (!room.withCheating) {
        return { error: 'Эту карту нельзя подкинуть' };
      }
      room.cheatLog.push({ cheaterId: socketId, reason: 'Подкинул карту не того номинала' });
    }

    player.hand.splice(cardIdx, 1);
    room.table.push({ attack: card, defense: null });
    room.passedIds = new Set();
    checkGameEnd(room);
    room.turnDeadline = Date.now() + 60000;
    return { room };
  }

  return { error: 'Недопустимое действие' };
}

function catchCheater(code, accuserId) {
  const room = rooms.get(code);
  if (!room || room.status !== 'playing') return { error: 'Игра не активна' };
  if (!room.withCheating) return { error: 'В этой комнате игра без шулерства' };

  const accuserIdx = room.players.findIndex((p) => p.id === accuserId);
  if (accuserIdx === -1) return { error: 'Игрок не найден' };

  if (room.cheatLog.length > 0) {
    const lastCheat = room.cheatLog[room.cheatLog.length - 1];
    const cheaterIdx = room.players.findIndex((p) => p.id === lastCheat.cheaterId);
    const cheater = room.players[cheaterIdx];
    if (cheater) {
      room.defenderIdx = cheaterIdx;
      finishTurn(room, true);
      return {
        room,
        caught: true,
        message: `Шулер ${cheater.name} пойман (${lastCheat.reason}) и забрал карты!`,
      };
    }
  }

  // Ложное обвинение — обвинивший забирает все карты со стола в наказание
  room.defenderIdx = accuserIdx;
  finishTurn(room, true);
  return {
    room,
    caught: false,
    message: `Нарушений не было! ${room.players[accuserIdx].name} забрал карты за ложное обвинение.`,
  };
}

function playerPass(code, socketId) {
  const room = rooms.get(code);
  if (!room || room.status !== 'playing') return { error: 'Игра не активна' };

  const playerIdx = room.players.findIndex((p) => p.id === socketId);
  if (playerIdx === -1 || playerIdx === room.defenderIdx) {
    return { error: 'Защищающийся не может нажать Бито или Пас' };
  }
  if (room.table.length === 0) return { error: 'Стол пуст' };
  if (!isNeighborOfDefender(room, playerIdx)) {
    return { error: 'Сейчас не ваша очередь подкидывать' };
  }

  const allBeaten = room.table.every((p) => p.defense !== null);

  // Если соперник НЕ нажал "Беру", нажать "Бито" можно ТОЛЬКО когда все карты отбиты
  if (!room.defenderTaking && !allBeaten) {
    return { error: 'Нельзя сказать Бито — соперник ещё не отбил все карты' };
  }

  room.passedIds.add(socketId);

  const activeThrowers = room.players.filter(
    (p, idx) =>
      !p.isOut &&
      idx !== room.defenderIdx &&
      p.hand.length > 0 &&
      isNeighborOfDefender(room, idx)
  );

  const everyoneConfirmed = activeThrowers.every((p) => room.passedIds.has(p.id));
  if (everyoneConfirmed) {
    finishTurn(room, room.defenderTaking);
  }
  return { room };
}


function playerTake(code, socketId) {
  const room = rooms.get(code);
  if (!room || room.status !== 'playing') return { error: 'Игра не активна' };

  const playerIdx = room.players.findIndex((p) => p.id === socketId);
  if (playerIdx !== room.defenderIdx) return { error: 'Забрать может только защищающийся' };
  if (room.table.length === 0) return { error: 'Стол пуст' };

  room.defenderTaking = true;
  const activeAttackers = room.players.filter(
    (p, idx) =>
      !p.isOut &&
      idx !== room.defenderIdx &&
      p.hand.length > 0 &&
      isNeighborOfDefender(room, idx)
  );
  if (activeAttackers.length === 0) {
    finishTurn(room, true);
  }
  return { room };
}

function removePlayer(socketId) {
  for (const [code, room] of rooms.entries()) {
    const idx = room.players.findIndex((p) => p.id === socketId);
    if (idx !== -1) {
      if (room.isBotGame) {
        rooms.delete(code);
        return null;
      }
      room.players.splice(idx, 1);
      if (room.players.length === 0) {
        rooms.delete(code);
      } else {
        if (room.hostId === socketId) {
          room.hostId = room.players[0].id;
        }
        if (room.status === 'playing') {
          room.status = 'waiting';
          room.table = [];
        }
      }
      return room;
    }
  }
  return null;
}

function getPublicRooms() {
  const list = [];
  for (const room of rooms.values()) {
    if (!room.isPrivate && !room.isBotGame && room.status === 'waiting') {
      list.push({
        code: room.code,
        hostName: room.players[0]?.name || 'Игрок',
        playersCount: room.players.length,
        maxPlayers: room.maxPlayers,
        deckSize: room.deckSize,
        bet: room.bet,
        isTransferMode: room.isTransferMode,
        withCheating: room.withCheating,
        neighborsOnly: room.neighborsOnly,
        allowDraw: room.allowDraw,
      });
    }
  }
  return list;
}

function serializeRoomForPlayer(room, viewerId) {
  return {
    code: room.code,
    hostId: room.hostId,
    deckSize: room.deckSize,
    maxPlayers: room.maxPlayers,
    bet: room.bet,
    isPrivate: room.isPrivate,
    isTransferMode: room.isTransferMode,
    withCheating: room.withCheating,
    neighborsOnly: room.neighborsOnly,
    allowDraw: room.allowDraw,
    isFirstDiscard: room.isFirstDiscard,
    isBotGame: room.isBotGame,
    status: room.status,
    deckCount: room.deck.length,
    trumpCard: room.trumpCard,
    trumpSuit: room.trumpSuit,
    table: room.table,
    attackerId: room.players[room.attackerIdx]?.id || null,
    defenderId: room.players[room.defenderIdx]?.id || null,
    defenderTaking: room.defenderTaking,
    passedIds: Array.from(room.passedIds),
    loserId: room.loserId,
    isDraw: room.isDraw,
    turnDeadline: room.turnDeadline,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      cardCount: p.hand.length,
      isOut: p.isOut,
      hand: p.id === viewerId ? p.hand : [],
    })),
  };
}

module.exports = {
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
};
