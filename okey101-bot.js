/**
 * Okey 101 Yapay Zeka Bot Motoru
 * 
 * Beklenen Taş (Tile) Formatı:
 * { id: number, color: 'red' | 'black' | 'blue' | 'yellow', number: 1..13, isFalseJoker: boolean }
 */
class Okey101Bot {
  constructor(options = {}) {
    this.minOpenScore = options.minOpenScore || 101; // Katlamalı oyunda dinamik artırılabilir
    this.minPairsToOpen = options.minPairsToOpen || 5;
    this.difficulty = options.difficulty || 'hard'; // 'easy' | 'normal' | 'hard'
  }

  /**
   * Ana Tur Fonksiyonu: Botun sırası geldiğinde tüm kararları sırayla verir.
   * @param {Object} gameState - Mevcut masa ve el durumu
   * @returns {Object} Botun hamle planı (drawSource, openSets, layoffs, discardTile)
   */
  playTurn(gameState) {
    const {
      hand,           // Botun elindeki taşlar (Array)
      okeyTile,       // O dönemin Okey taşı { color, number }
      sideTile,       // Sol oyuncunun yere attığı son taş (veya null)
      hasOpened,      // Bot daha önce el açtı mı? (boolean)
      tableSets,      // Masada açık olan tüm per/seriler
      currentMinScore // Katlamalı varsa masadaki son açılış puanı (yoksa 101)
    } = gameState;

    const targetScore = Math.max(this.minOpenScore, currentMinScore || 101);
    let workingHand = [...hand];
    let drawSource = 'deck'; // 'deck' (ortadan) veya 'side' (yandan)

    // 1. ADIM: Yandan taş alınmalı mı?
    if (sideTile && this.shouldTakeSideTile(workingHand, sideTile, okeyTile, hasOpened, tableSets, targetScore)) {
      drawSource = 'side';
      workingHand.push(sideTile);
    }
    // Not: Eğer 'deck' seçildiyse, oyun motorunuz desteden çekilen taşı workingHand'e ekleyip
    // executePostDraw(workingHand, ...) metodunu çağırmalıdır. Aşağıdaki akış çekim sonrası içindir:

    return {
      drawSource,
      evaluateAfterDraw: (drawnTile) => {
        if (drawSource === 'deck' && drawnTile) {
          workingHand.push(drawnTile);
        }
        return this.decidePostDrawActions(workingHand, okeyTile, hasOpened, tableSets, targetScore, drawSource === 'side' ? sideTile : null);
      }
    };
  }

  /**
   * Taş çekildikten sonraki aksiyonlar: El açma, işleme ve taş atma
   */
  decidePostDrawActions(hand, okeyTile, hasOpened, tableSets, targetScore, mandatoryTile = null) {
    let currentHand = [...hand];
    let openedNow = false;
    let openPayload = null;
    let layoffs = [];

    // 2. ADIM: Henüz el açılmadıysa 101 veya 5 çift kontrolü yap
    if (!hasOpened) {
      const bestSeries = this.findBestSeriesOpening(currentHand, okeyTile);
      const bestPairs = this.findPairsOpening(currentHand, okeyTile);

      // Yandan taş alındıysa, o taşın açılan perlerde kullanılması zorunludur
      const isMandatoryUsedInSeries = !mandatoryTile || bestSeries.sets.some(s => s.tiles.some(t => t.id === mandatoryTile.id));
      const isMandatoryUsedInPairs = !mandatoryTile || bestPairs.pairs.some(p => p.some(t => t.id === mandatoryTile.id));

      if (bestSeries.totalScore >= targetScore && isMandatoryUsedInSeries) {
        openedNow = true;
        openPayload = { type: 'series', sets: bestSeries.sets, score: bestSeries.totalScore };
        const usedIds = new Set(bestSeries.sets.flatMap(s => s.tiles.map(t => t.id)));
        currentHand = currentHand.filter(t => !usedIds.has(t.id));
      } else if (bestPairs.pairs.length >= this.minPairsToOpen && isMandatoryUsedInPairs) {
        openedNow = true;
        openPayload = { type: 'pairs', sets: bestPairs.pairs };
        const usedIds = new Set(bestPairs.pairs.flat().map(t => t.id));
        currentHand = currentHand.filter(t => !usedIds.has(t.id));
      }
    }

    // 3. ADIM: El açıksa (önceden veya şimdi açıldıysa) yeni per açma ve masaya işleme
    const isNowOpen = hasOpened || openedNow;
    if (isNowOpen && openPayload?.type !== 'pairs') {
      // Elde kalanlardan yeni 3+ per/seri varsa onları da indir
      const extraSets = this.findBestSeriesOpening(currentHand, okeyTile);
      if (extraSets.sets.length > 0 && currentHand.length - extraSets.usedCount >= 1) {
        openPayload = openPayload || { type: 'extra', sets: [] };
        openPayload.sets.push(...extraSets.sets);
        const usedIds = new Set(extraSets.sets.flatMap(s => s.tiles.map(t => t.id)));
        currentHand = currentHand.filter(t => !usedIds.has(t.id));
      }

      // Masadaki mevcut açık setlere işleme yap (Bitmek için en az 1 taş atmalıyız)
      const allTableSets = [...(tableSets || []), ...(openPayload?.sets || [])];
      const layoffResult = this.findLayoffs(currentHand, allTableSets, okeyTile);
      layoffs = layoffResult.layoffs;
      const laidOffIds = new Set(layoffs.map(l => l.tile.id));
      currentHand = currentHand.filter(t => !laidOffIds.has(t.id));
    }

    // 4. ADIM: Yere atılacak en uygun taşı seç
    const discardTile = this.chooseDiscard(currentHand, okeyTile, [...(tableSets || []), ...(openPayload?.sets || [])]);

    return {
      openPayload,   // Masaya açılacak yeni setler (varsa)
      layoffs,       // Mevcut setlere işlenecek taşlar [{ tile, targetSetId, position }]
      discardTile,   // Yere atılacak taş
      isWinningMove: isNowOpen && currentHand.length === 1 // Son taşı atıp bitiyor mu?
    };
  }

  /**
   * Yandan taş alma kararı (101 kuralı: el açmadan yandan alınırsa o tur açmak zorunludur)
   */
  shouldTakeSideTile(hand, sideTile, okeyTile, hasOpened, tableSets, targetScore) {
    if (this.isRealOkey(sideTile, okeyTile)) return true;

    const simulatedHand = [...hand, sideTile];

    if (!hasOpened) {
      const best = this.findBestSeriesOpening(simulatedHand, okeyTile);
      const usesSideTile = best.sets.some(s => s.tiles.some(t => t.id === sideTile.id));
      return best.totalScore >= targetScore && usesSideTile;
    } else {
      // El zaten açıksa, taş masaya işlenebiliyorsa veya elde yeni bir per tamamlıyorsa al
      if (this.canLayoffSingleTile(sideTile, tableSets, okeyTile)) return true;
      const extra = this.findBestSeriesOpening(simulatedHand, okeyTile);
      return extra.sets.some(s => s.tiles.some(t => t.id === sideTile.id));
    }
  }

  /**
   * Taşın gerçek değerini ve rengini çözer (Sahte Okey ve Okey ayrımı)
   */
  normalizeTile(tile, okeyTile) {
    if (!tile.isFalseJoker && tile.color === okeyTile.color && tile.number === okeyTile.number) {
      return { ...tile, effColor: null, effNumber: null, isWild: true };
    }
    if (tile.isFalseJoker) {
      return { ...tile, effColor: okeyTile.color, effNumber: okeyTile.number, isWild: false };
    }
    return { ...tile, effColor: tile.color, effNumber: tile.number, isWild: false };
  }

  isRealOkey(tile, okeyTile) {
    return !tile.isFalseJoker && tile.color === okeyTile.color && tile.number === okeyTile.number;
  }

  /**
   * Eldeki taşlardan çakışmayan ve en yüksek puanı veren Seri/Per kombinasyonunu bulur
   */
  findBestSeriesOpening(hand, okeyTile) {
    const normalized = hand.map(t => this.normalizeTile(t, okeyTile));
    const wilds = normalized.filter(t => t.isWild);
    const normals = normalized.filter(t => !t.isWild);

    const candidates = [];

    // A. Aynı Sayı Farklı Renk Perleri (Groups)
    for (let num = 1; num <= 13; num++) {
      const sameNum = normals.filter(t => t.effNumber === num);
      const byColor = new Map();
      sameNum.forEach(t => {
        if (!byColor.has(t.effColor)) byColor.set(t.effColor, t);
      });
      const distinct = Array.from(byColor.values());

      if (distinct.length >= 3) {
        candidates.push({ type: 'group', tiles: distinct.slice(0, 3), score: num * 3, wildsUsed: 0 });
        if (distinct.length === 4) {
          candidates.push({ type: 'group', tiles: distinct, score: num * 4, wildsUsed: 0 });
        }
      } else if (distinct.length === 2 && wilds.length > 0) {
        candidates.push({ type: 'group', tiles: [...distinct, wilds[0]], score: num * 3, wildsUsed: 1 });
      }
    }

    // B. Aynı Renk Ardışık Seriler (Runs)
    const colors = ['red', 'black', 'blue', 'yellow'];
    for (const color of colors) {
      const colorTiles = normals.filter(t => t.effColor === color).sort((a, b) => a.effNumber - b.effNumber);
      const uniqueByNum = new Map();
      colorTiles.forEach(t => {
        if (!uniqueByNum.has(t.effNumber)) uniqueByNum.set(t.effNumber, t);
      });

      // Okeysiz ardışık seriler
      for (let start = 1; start <= 11; start++) {
        let seq = [];
        let score = 0;
        for (let n = start; n <= 13; n++) {
          if (uniqueByNum.has(n)) {
            seq.push(uniqueByNum.get(n));
            score += n;
            if (seq.length >= 3) {
              candidates.push({ type: 'run', tiles: [...seq], score, wildsUsed: 0 });
            }
          } else {
            break;
          }
        }
      }

      // 1 Okeyli ardışık seriler
      if (wilds.length > 0) {
        for (let start = 1; start <= 11; start++) {
          for (let len = 3; len <= 13 - start + 1; len++) {
            let seq = [];
            let missingCount = 0;
            let score = 0;
            for (let n = start; n < start + len; n++) {
              if (uniqueByNum.has(n)) {
                seq.push(uniqueByNum.get(n));
              } else {
                missingCount++;
                seq.push(wilds[0]);
              }
              score += n;
            }
            if (missingCount === 1) {
              candidates.push({ type: 'run', tiles: seq, score, wildsUsed: 1 });
            }
          }
        }
      }
    }

    // Puanı yüksek adayları öne al
    candidates.sort((a, b) => b.score - a.score);

    let best = { totalScore: 0, sets: [], usedCount: 0 };

    let steps = 0;
    const backtrack = (idx, usedIds, wildsUsedCount, currentSets, currentScore) => {
      if (++steps > 20000) return; // tarayıcı donmasın diye arama sınırı
      if (currentScore > best.totalScore) {
        best = {
          totalScore: currentScore,
          sets: [...currentSets],
          usedCount: usedIds.size + wildsUsedCount
        };
      }
      if (idx >= candidates.length) return;

      for (let i = idx; i < candidates.length; i++) {
        const cand = candidates[i];
        if (wildsUsedCount + cand.wildsUsed > wilds.length) continue;

        const normalTiles = cand.tiles.filter(t => !t.isWild);
        if (normalTiles.some(t => usedIds.has(t.id))) continue;

        // Kullanılan gerçek okeyleri ata
        const assignedTiles = cand.tiles.map(t => (t.isWild ? wilds[wildsUsedCount] : t));
        normalTiles.forEach(t => usedIds.add(t.id));

        currentSets.push({ type: cand.type, tiles: assignedTiles, score: cand.score });
        backtrack(i + 1, usedIds, wildsUsedCount + cand.wildsUsed, currentSets, currentScore + cand.score);
        currentSets.pop();

        normalTiles.forEach(t => usedIds.delete(t.id));
      }
    };

    backtrack(0, new Set(), 0, [], 0);
    return best;
  }

  /**
   * Çift açma kontrolü (En az 5 çift)
   */
  findPairsOpening(hand, okeyTile) {
    const normalized = hand.map(t => this.normalizeTile(t, okeyTile));
    const wilds = normalized.filter(t => t.isWild);
    const normals = normalized.filter(t => !t.isWild);

    const groups = new Map();
    normals.forEach(t => {
      const key = `${t.effColor}_${t.effNumber}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    });

    const pairs = [];
    const singles = [];

    groups.forEach(list => {
      if (list.length >= 2) {
        pairs.push([list[0], list[1]]);
      } else {
        singles.push(list[0]);
      }
    });

    // Kalan tek taşları Okey ile çiftle
    let wIdx = 0;
    while (wIdx < wilds.length && singles.length > 0) {
      pairs.push([singles.pop(), wilds[wIdx++]]);
    }

    return { pairs };
  }

  /**
   * Masadaki açık setlere işlenebilecek taşları bulur
   */
  findLayoffs(hand, tableSets, okeyTile) {
    const layoffs = [];
    const remaining = [...hand];

    // Bitmek için elde daima en az 1 atılacak taş kalmalı
    for (let i = remaining.length - 1; i >= 0 && remaining.length > 1; i--) {
      const tile = remaining[i];
      const match = this.canLayoffSingleTile(tile, tableSets, okeyTile);
      if (match) {
        layoffs.push({ tile, ...match });
        remaining.splice(i, 1);
      }
    }

    return { layoffs };
  }

  canLayoffSingleTile(tile, tableSets, okeyTile) {
    const norm = this.normalizeTile(tile, okeyTile);
    if (norm.isWild) return null; // Okey'i işlemek yerine elde tutmak daha güvenlidir

    for (const set of tableSets || []) {
      if (!set || !Array.isArray(set.tiles)) continue; // çiftler (dizi) atlanır
      const setNorms = set.tiles.map(t => this.normalizeTile(t, okeyTile));

      if (set.type === 'group' && setNorms.length < 4) {
        const targetNum = setNorms.find(t => !t.isWild)?.effNumber;
        const existingColors = new Set(setNorms.filter(t => !t.isWild).map(t => t.effColor));
        if (norm.effNumber === targetNum && !existingColors.has(norm.effColor)) {
          return { targetSetId: set.id, position: 'end' };
        }
      }

      if (set.type === 'run') {
        const firstRealIdx = setNorms.findIndex(t => !t.isWild);
        if (firstRealIdx === -1) continue;
        const targetColor = setNorms[firstRealIdx].effColor;
        const startNum = setNorms[firstRealIdx].effNumber - firstRealIdx;
        const endNum = startNum + setNorms.length - 1;

        if (norm.effColor === targetColor) {
          if (norm.effNumber === startNum - 1 && startNum > 1) {
            return { targetSetId: set.id, position: 'start' };
          }
          if (norm.effNumber === endNum + 1 && endNum < 13) {
            return { targetSetId: set.id, position: 'end' };
          }
        }
      }
    }
    return null;
  }

  /**
   * Eldeki en işlevsiz ve ceza riski en düşük taşı seçip yere atar
   */
  chooseDiscard(hand, okeyTile, tableSets) {
    if (hand.length === 1) return hand[0];

    const normalized = hand.map(t => this.normalizeTile(t, okeyTile));

    const scored = normalized.map(tile => {
      if (tile.isWild) return { tile, utility: 10000 }; // Okey atılmaz

      let utility = 0;

      // 1. İşlek taş cezası koruması: Masaya işlenebilen taşı yere atma!
      if (this.canLayoffSingleTile(tile, tableSets, okeyTile)) {
        utility += 60;
      }

      // 2. Eldeki diğer taşlarla potansiyel per/seri yakınlığı
      for (const other of normalized) {
        if (other.id === tile.id || other.isWild) continue;

        // Aynı sayı farklı renk (Per adayı)
        if (other.effNumber === tile.effNumber && other.effColor !== tile.effColor) {
          utility += 25;
        }
        // Aynı renk ardışık veya 1 boşluklu (Seri adayı)
        if (other.effColor === tile.effColor) {
          const diff = Math.abs(other.effNumber - tile.effNumber);
          if (diff === 1) utility += 30;
          else if (diff === 2) utility += 15;
          else if (diff === 0) utility -= 10; // Çift taş (seri oyununda fazlalık)
        }
      }

      // 3. Eşitlik bozucu: İşe yaramayan taşlar arasında büyük sayıyı at ki elinde kalırsa az ceza ye
      utility -= tile.effNumber * 0.4;

      return { tile, utility };
    });

    scored.sort((a, b) => a.utility - b.utility);

    // Zorluk ayarı: 'easy' modda bazen 2. veya 3. en kötü taşı seçebilir
    if (this.difficulty === 'easy' && scored.length > 2 && Math.random() < 0.35) {
      return scored[1].tile;
    }

    return scored[0].tile;
  }
}
if (typeof window !== 'undefined') window.Okey101Bot = Okey101Bot;
if (typeof module !== 'undefined') module.exports = Okey101Bot;
