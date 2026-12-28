const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];

const RANKS_BY_DECK = {
  24: Array.from({ length: 6 }, (_, i) => i + 9),
  36: Array.from({ length: 9 }, (_, i) => i + 6),
  52: Array.from({ length: 13 }, (_, i) => i + 2),
};


function createDeck(deckSize = 36) {
  const validSize = [24, 36, 52].includes(Number(deckSize)) ? Number(deckSize) : 36;
  const ranks = RANKS_BY_DECK[validSize];
  const deck = [];

  for (const suit of SUITS) {
    for (const rank of ranks) {
      deck.push({ id: `${rank}_${suit}`, suit, rank });
    }
  }

  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = deck[i];
    deck[i] = deck[j];
    deck[j] = temp;
  }
  return deck;
}

function canBeat(attackCard, defendCard, trumpSuit) {
  if (attackCard.suit === defendCard.suit) {
    return defendCard.rank > attackCard.rank;
  }
  return defendCard.suit === trumpSuit;
}

function getTableRanks(table) {
  const ranks = new Set();
  for (const pair of table) {
    ranks.add(pair.attack.rank);
    if (pair.defense) {
      ranks.add(pair.defense.rank);
    }
  }
  return ranks;
}

function getMaxTableCards(isFirstDiscard) {
  return isFirstDiscard ? 5 : 6;
}

function canThrowIn(card, table, defenderCardCount, isFirstDiscard = false) {
  const maxCards = getMaxTableCards(isFirstDiscard);
  const unbeatCount = table.filter((p) => !p.defense).length;

  if (table.length >= maxCards || unbeatCount >= defenderCardCount) {
    return false;
  }
  if (table.length === 0) {
    return true;
  }
  return getTableRanks(table).has(card.rank);
}

function canTransfer(card, table, isTransferMode, nextDefenderCardCount) {
  if (!isTransferMode || table.length === 0) return false;
  if (table.some((p) => p.defense !== null)) return false;
  if (table.length + 1 > nextDefenderCardCount) return false;
  return table[0].attack.rank === card.rank;
}

function sortHand(hand, trumpSuit) {
  return [...hand].sort((a, b) => {
    const aTrump = a.suit === trumpSuit ? 1 : 0;
    const bTrump = b.suit === trumpSuit ? 1 : 0;
    if (aTrump !== bTrump) return aTrump - bTrump;
    if (a.suit !== b.suit) return a.suit.localeCompare(b.suit);
    return a.rank - b.rank;
  });
}

function findFirstAttacker(players, trumpSuit) {
  let lowestTrump = 15;
  let attackerIdx = 0;
  players.forEach((player, idx) => {
    for (const card of player.hand) {
      if (card.suit === trumpSuit && card.rank < lowestTrump) {
        lowestTrump = card.rank;
        attackerIdx = idx;
      }
    }
  });
  return attackerIdx;
}

function refillHands(game) {
  const order = [];
  const total = game.players.length;
  for (let i = 0; i < total; i++) {
    const idx = (game.attackerIdx + i) % total;
    if (idx !== game.defenderIdx) order.push(idx);
  }
  order.push(game.defenderIdx);

  for (const idx of order) {
    const player = game.players[idx];
    while (player.hand.length < 6 && game.deck.length > 0) {
      player.hand.push(game.deck.pop());
    }
    player.hand = sortHand(player.hand, game.trumpSuit);
  }
}

module.exports = {
  createDeck,
  canBeat,
  canThrowIn,
  canTransfer,
  getMaxTableCards,
  sortHand,
  findFirstAttacker,
  refillHands,
};
