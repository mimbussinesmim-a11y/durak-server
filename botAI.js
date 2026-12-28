const { canBeat, canThrowIn, canTransfer } = require('./gameEngine');

function cardScore(card, trumpSuit) {
  return card.rank + (card.suit === trumpSuit ? 20 : 0);
}

function chooseBotAction(room, botPlayer) {
  const difficulty = room.botDifficulty || 'medium';
  const botIdx = room.players.findIndex((p) => p.id === botPlayer.id);
  const isDefender = botIdx === room.defenderIdx;
  const hand = [...botPlayer.hand].sort(
    (a, b) => cardScore(a, room.trumpSuit) - cardScore(b, room.trumpSuit)
  );

  // 1. Логика защиты
  if (isDefender) {
    if (room.defenderTaking) return null;

    const unbeatenIdx = room.table.findIndex((p) => !p.defense);
    if (unbeatenIdx === -1) return null;

    // Проверка перевода (на среднем и сложном уровне)
    if (difficulty !== 'easy' && room.isTransferMode) {
      const nextDefIdx = (room.defenderIdx + 1) % room.players.length;
      const nextDef = room.players[nextDefIdx];
      const transferCard = hand.find((c) =>
        canTransfer(c, room.table, true, nextDef.hand.length)
      );
      if (transferCard) {
        if (difficulty === 'hard' || transferCard.suit !== room.trumpSuit) {
          return { type: 'play', cardId: transferCard.id, targetPairIndex: -1 };
        }
      }
    }

    const attackCard = room.table[unbeatenIdx].attack;
    const validDefends = hand.filter((c) => canBeat(attackCard, c, room.trumpSuit));

    if (validDefends.length === 0) {
      return { type: 'take' };
    }

    if (difficulty === 'easy') {
      const rnd = validDefends[Math.floor(Math.random() * validDefends.length)];
      return { type: 'play', cardId: rnd.id, targetPairIndex: unbeatenIdx };
    }

    const chosen = validDefends[0];
    if (
      difficulty === 'hard' &&
      room.deck.length > 10 &&
      chosen.suit === room.trumpSuit &&
      chosen.rank >= 13 &&
      room.table.length <= 2
    ) {
      return { type: 'take' };
    }

    return { type: 'play', cardId: chosen.id, targetPairIndex: unbeatenIdx };
  }

  // 2. Логика атаки и подкидывания
  const defender = room.players[room.defenderIdx];
  if (!defender) return null;

  const validAttacks = hand.filter((c) =>
    canThrowIn(c, room.table, defender.hand.length)
  );

  // Первый ход в раунде
  if (room.table.length === 0) {
    if (botIdx !== room.attackerIdx || validAttacks.length === 0) return null;
    if (difficulty === 'easy') {
      const rnd = validAttacks[Math.floor(Math.random() * validAttacks.length)];
      return { type: 'play', cardId: rnd.id, targetPairIndex: null };
    }
    return { type: 'play', cardId: validAttacks[0].id, targetPairIndex: null };
  }

  // Если на столе есть неотбитая карта, а защитник ещё не нажал "Беру" — ждём
  const allBeaten = room.table.every((p) => p.defense !== null);
  if (!allBeaten && !room.defenderTaking) return null;

  // Если бот уже нажал "Бито" — больше ничего не делает
  if (room.passedIds.has(botPlayer.id)) return null;

  if (validAttacks.length > 0 && defender.hand.length > 0) {
    if (difficulty === 'easy' && Math.random() < 0.6) {
      return { type: 'pass' };
    }
    const candidate = validAttacks[0];
    const maxScoreToThrow =
      difficulty === 'hard' && room.deck.length > 6 ? 11 : 17;

    if (cardScore(candidate, room.trumpSuit) <= maxScoreToThrow) {
      return { type: 'play', cardId: candidate.id, targetPairIndex: null };
    }
  }

  return { type: 'pass' };
}

module.exports = { chooseBotAction };
