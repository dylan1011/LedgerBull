package com.ledgerbull.position.service;

import com.ledgerbull.position.client.dto.ExecutionIngestFill;
import com.ledgerbull.position.entity.ProcessedFillEntity;
import com.ledgerbull.position.money.Money;
import com.ledgerbull.position.repository.ProcessedFillRepository;
import com.ledgerbull.position.web.dto.IngestFillsResponse;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ProcessedFillWriter {

    private static final Logger log = LoggerFactory.getLogger(ProcessedFillWriter.class);

    private final ProcessedFillRepository processedFillRepository;

    public ProcessedFillWriter(ProcessedFillRepository processedFillRepository) {
        this.processedFillRepository = processedFillRepository;
    }

    /**
     * Saves trade records not seen before, keyed by execution's fill id. One query finds which
     * keys already exist. A legacy row (composite key, no execution fill id) that matches a record
     * is upgraded in place, so old data is never counted twice.
     */
    @Transactional
    public IngestFillsResponse persistNewFills(List<ExecutionIngestFill> fills) {
        int seen = 0;
        int ingested = 0;
        int duplicates = 0;

        Set<String> keys = fills.stream()
                .map(f -> FillIdempotencyKey.fromExecutionFillId(f.id()))
                .collect(Collectors.toSet());
        Set<String> existing = keys.isEmpty()
                ? Set.of()
                : processedFillRepository.findAllBySourceFillIdIn(keys).stream()
                        .map(ProcessedFillEntity::getSourceFillId)
                        .collect(Collectors.toSet());
        boolean hasLegacyRows = processedFillRepository.existsByExecutionFillIdIsNull();
        Set<Long> seenIds = new HashSet<>();

        for (ExecutionIngestFill fill : fills) {
            if (!seenIds.add(fill.id())) {
                continue;
            }
            seen++;
            String sourceFillId = FillIdempotencyKey.fromExecutionFillId(fill.id());
            if (existing.contains(sourceFillId)) {
                duplicates++;
                continue;
            }
            long fillPriceTicks = Money.toTicks(fill.price());

            if (hasLegacyRows) {
                String legacyKey = FillIdempotencyKey.fromComposite(
                        fill.taker_order_id(), fill.maker_order_id(), fill.symbol(), fillPriceTicks, fill.quantity());
                Optional<ProcessedFillEntity> legacy =
                        processedFillRepository.findFirstBySourceFillIdAndExecutionFillIdIsNull(legacyKey);
                if (legacy.isPresent()) {
                    ProcessedFillEntity row = legacy.get();
                    row.setSourceFillId(sourceFillId);
                    row.setExecutionFillId(fill.id());
                    processedFillRepository.save(row);
                    duplicates++;
                    log.debug("Upgraded legacy fill key {} -> {}", legacyKey, sourceFillId);
                    continue;
                }
            }

            ProcessedFillEntity entity = new ProcessedFillEntity();
            entity.setSourceFillId(sourceFillId);
            entity.setExecutionFillId(fill.id());
            entity.setTakerOrderId(fill.taker_order_id());
            entity.setMakerOrderId(fill.maker_order_id());
            entity.setSymbol(fill.symbol());
            entity.setFillPrice(fillPriceTicks);
            entity.setFillQuantity(fill.quantity());
            entity.setTakerSide(fill.taker_side());
            entity.setFillCreatedAt(parseFillCreatedAt(fill.created_at()));

            try {
                processedFillRepository.save(entity);
                ingested++;
            } catch (DataIntegrityViolationException ex) {
                duplicates++;
                log.debug("Duplicate fill skipped via UNIQUE constraint: {}", sourceFillId);
            }
        }

        return new IngestFillsResponse(seen, ingested, duplicates, true);
    }

    private static OffsetDateTime parseFillCreatedAt(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return OffsetDateTime.parse(raw);
        } catch (DateTimeParseException ex) {
            log.warn("Could not parse fill created_at '{}': {}", raw, ex.getMessage());
            return null;
        }
    }
}
