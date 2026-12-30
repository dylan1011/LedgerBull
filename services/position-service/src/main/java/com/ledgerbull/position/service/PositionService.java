package com.ledgerbull.position.service;

import com.ledgerbull.position.client.MarketPriceClient;
import com.ledgerbull.position.entity.LotEntity;
import com.ledgerbull.position.entity.PositionEntity;
import com.ledgerbull.position.entity.ProcessedFillEntity;
import com.ledgerbull.position.money.Money;
import com.ledgerbull.position.repository.LotRepository;
import com.ledgerbull.position.repository.PositionRepository;
import com.ledgerbull.position.repository.ProcessedFillRepository;
import com.ledgerbull.position.risk.PostTradeRiskMonitor;
import com.ledgerbull.position.web.dto.LotResponse;
import com.ledgerbull.position.web.dto.PositionSummaryResponse;
import com.ledgerbull.position.web.dto.RecomputePositionsResponse;
import com.ledgerbull.position.web.dto.SymbolPositionResponse;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class PositionService {

    private static final Logger log = LoggerFactory.getLogger(PositionService.class);
    private static final String BUY = "BUY";
    private static final String SELL = "SELL";

    private final ProcessedFillRepository processedFillRepository;
    private final PositionRepository positionRepository;
    private final LotRepository lotRepository;
    private final MarketPriceClient marketPriceClient;
    private final PostTradeRiskMonitor postTradeRiskMonitor;
    private final SymbolRiskStatusService symbolRiskStatusService;

    public PositionService(
            ProcessedFillRepository processedFillRepository,
            PositionRepository positionRepository,
            LotRepository lotRepository,
            MarketPriceClient marketPriceClient,
            PostTradeRiskMonitor postTradeRiskMonitor,
            SymbolRiskStatusService symbolRiskStatusService) {
        this.processedFillRepository = processedFillRepository;
        this.positionRepository = positionRepository;
        this.lotRepository = lotRepository;
        this.marketPriceClient = marketPriceClient;
        this.postTradeRiskMonitor = postTradeRiskMonitor;
        this.symbolRiskStatusService = symbolRiskStatusService;
    }

    /**
     * Full recompute: clears lots, resets realized PnL, replays all processed fills chronologically
     * to rebuild net_quantity, FIFO lots, and realized_pnl. Idempotent.
     */
    @Transactional
    public RecomputePositionsResponse recomputePositions() {
        lotRepository.deleteAllInBatch();

        List<ProcessedFillEntity> fills = processedFillRepository.findAll();
        fills.sort(Comparator
                .comparing(ProcessedFillEntity::getFillCreatedAt, Comparator.nullsLast(Comparator.naturalOrder()))
                .thenComparing(ProcessedFillEntity::getId, Comparator.nullsLast(Comparator.naturalOrder())));
        Map<String, List<LotEntity>> openLotsBySymbol = new HashMap<>();
        Map<String, Long> netBySymbol = new HashMap<>();
        Map<String, Long> realizedBySymbol = new HashMap<>();
        List<LotEntity> allLots = new ArrayList<>();
        long nextSequenceNo = 1L;

        for (ProcessedFillEntity fill : fills) {
            String takerSide = fill.getTakerSide();
            if (takerSide == null || takerSide.isBlank()) {
                continue;
            }
            String side = takerSide.trim().toUpperCase();
            String symbol = fill.getSymbol();
            long quantity = fill.getFillQuantity();
            long priceTicks = fill.getFillPrice();

            if (!BUY.equals(side) && !SELL.equals(side)) {
                log.warn("Skipping fill {} with unknown taker_side: {}", fill.getSourceFillId(), takerSide);
                continue;
            }
            List<LotEntity> openLots = openLotsBySymbol.computeIfAbsent(symbol, key -> new ArrayList<>());
            // Close opposite-side lots first (FIFO); any quantity left opens a new lot on this side.
            Match match = closeOppositeLotsFifo(openLots, side, quantity, priceTicks);
            if (match.leftover() > 0L) {
                LotEntity lot = new LotEntity();
                lot.setSymbol(symbol);
                lot.setSide(side);
                lot.setOriginalQuantity(match.leftover());
                lot.setRemainingQuantity(match.leftover());
                lot.setPrice(priceTicks);
                lot.setSequenceNo(nextSequenceNo++);
                lot.setSourceFillId(fill.getSourceFillId());
                allLots.add(lot);
                openLots.add(lot);
            }
            realizedBySymbol.merge(symbol, match.realized(), Long::sum);
            netBySymbol.merge(symbol, BUY.equals(side) ? quantity : -quantity, Long::sum);
        }

        lotRepository.saveAll(allLots);

        Set<String> symbols = new TreeSet<>();
        symbols.addAll(netBySymbol.keySet());
        symbols.addAll(realizedBySymbol.keySet());

        // Also reset any leftover position rows whose fills were cleared but positions remain.
        for (PositionEntity existing : positionRepository.findAll()) {
            symbols.add(existing.getSymbol());
        }

        List<SymbolPositionResponse> updated = new ArrayList<>();
        for (String symbol : symbols) {
            long netQuantity = netBySymbol.getOrDefault(symbol, 0L);
            long realizedPnl = realizedBySymbol.getOrDefault(symbol, 0L);

            PositionEntity position = positionRepository
                    .findBySymbol(symbol)
                    .orElseGet(PositionEntity::new);
            position.setSymbol(symbol);
            position.setNetQuantity(netQuantity);
            position.setRealizedPnl(realizedPnl);
            positionRepository.save(position);

            // Phase 5E: detect+record breaches on settled state (never throws; does not alter PnL).
            postTradeRiskMonitor.evaluateAfterFill(symbol, netQuantity, realizedPnl);

            updated.add(new SymbolPositionResponse(symbol, netQuantity, realizedPnl, Money.toHuman(realizedPnl)));
        }

        return new RecomputePositionsResponse(updated.size(), updated);
    }

    /** Realized PnL (ticks) from closed quantity, and the quantity left to open a new lot. */
    record Match(long realized, long leftover) {
    }

    /**
     * Closes open lots on the opposite side, oldest first. A BUY closes short (SELL) lots and
     * realizes {@code (lotPrice - buyPrice) x qty}; a SELL closes long (BUY) lots and realizes
     * {@code (sellPrice - lotPrice) x qty}. What is not closed is returned as leftover. Only one
     * side has open quantity at a time, so a fill bigger than the open lots flips the position.
     */
    static Match closeOppositeLotsFifo(List<LotEntity> openLots, String side, long qty, long priceTicks) {
        String opposite = BUY.equals(side) ? SELL : BUY;
        long remaining = qty;
        long realized = 0L;
        for (LotEntity lot : openLots) {
            if (remaining == 0L) {
                break;
            }
            long lotRemaining = lot.getRemainingQuantity();
            if (lotRemaining <= 0L || !opposite.equals(lotSide(lot))) {
                continue;
            }
            long take = Math.min(remaining, lotRemaining);
            long perUnit = BUY.equals(side) ? lot.getPrice() - priceTicks : priceTicks - lot.getPrice();
            realized += Money.multiplyQtyPrice(take, perUnit);
            lot.setRemainingQuantity(lotRemaining - take);
            remaining -= take;
        }
        return new Match(realized, remaining);
    }

    /** Lots without a side were all opened by buys (long-only data before Phase 7). */
    private static String lotSide(LotEntity lot) {
        return SELL.equals(lot.getSide()) ? SELL : BUY;
    }

    @Transactional(readOnly = true)
    public List<PositionSummaryResponse> listPositions() {
        return positionRepository.findAllByOrderBySymbolAsc().stream()
                .map(this::buildPositionView)
                .toList();
    }

    // Phase 11: one read-only transaction, so a cut database costs one 3 s connection wait and a
    // 503, not one wait per query (seen: no answer within 6 s with the position DB cut).
    @Transactional(readOnly = true)
    public Optional<PositionSummaryResponse> getPosition(String symbol) {
        if (symbol == null || symbol.isBlank()) {
            return Optional.empty();
        }
        String sym = symbol.trim();
        Optional<PositionEntity> existing = positionRepository.findBySymbol(sym);
        if (existing.isPresent()) {
            return Optional.of(buildPositionView(existing.get()));
        }
        // No position row yet — still surface a KILLED kill-state so execution can block.
        var risk = symbolRiskStatusService.getOrDefaultActive(sym);
        if (risk.isKilled()) {
            return Optional.of(emptyPositionWithRisk(sym, risk));
        }
        return Optional.empty();
    }

    /**
     * Read-time unrealized PnL for a symbol. Empty when the latest price is unavailable —
     * never {@code 0} for a missing price.
     */
    public Optional<Long> computeUnrealizedPnl(String symbol) {
        return marketPriceClient.getLatestPriceTicks(symbol).map(price -> sumUnrealized(symbol, price));
    }

    /**
     * Shared per-symbol response builder used by both list and single-symbol endpoints
     * so the shapes never drift.
     */
    private PositionSummaryResponse buildPositionView(PositionEntity position) {
        String symbol = position.getSymbol();
        Optional<Long> currentPrice = marketPriceClient.getLatestPriceTicks(symbol);
        Optional<Long> unrealized = currentPrice.map(price -> sumUnrealized(symbol, price));
        var risk = symbolRiskStatusService.getOrDefaultActive(symbol);

        return new PositionSummaryResponse(
                symbol,
                position.getNetQuantity(),
                position.getRealizedPnl(),
                Money.toHuman(position.getRealizedPnl()),
                unrealized.orElse(null),
                unrealized.map(Money::toHuman).orElse(null),
                currentPrice.orElse(null),
                currentPrice.map(Money::toHuman).orElse(null),
                risk.getStatus(),
                risk.getReason());
    }

    private PositionSummaryResponse emptyPositionWithRisk(
            String symbol, com.ledgerbull.position.entity.SymbolRiskStatusEntity risk) {
        return new PositionSummaryResponse(
                symbol,
                0L,
                0L,
                Money.toHuman(0L),
                null,
                null,
                null,
                null,
                risk.getStatus(),
                risk.getReason());
    }

    private long sumUnrealized(String symbol, long currentPriceTicks) {
        long unrealized = 0L;
        List<LotEntity> openLots =
                lotRepository.findBySymbolAndRemainingQuantityGreaterThanOrderBySequenceNoAsc(symbol, 0L);
        for (LotEntity lot : openLots) {
            long perUnit = SELL.equals(lotSide(lot))
                    ? lot.getPrice() - currentPriceTicks // short gains when price falls
                    : currentPriceTicks - lot.getPrice();
            unrealized += Money.multiplyQtyPrice(lot.getRemainingQuantity(), perUnit);
        }
        return unrealized;
    }

    public List<LotResponse> listLots(String symbol) {
        return lotRepository.findBySymbolOrderBySequenceNoAsc(symbol).stream()
                .map(lot -> new LotResponse(
                        lot.getSymbol(),
                        lot.getSide(),
                        lot.getOriginalQuantity(),
                        lot.getRemainingQuantity(),
                        lot.getPrice(),
                        Money.toHuman(lot.getPrice()),
                        lot.getSequenceNo(),
                        lot.getSourceFillId()))
                .toList();
    }
}
