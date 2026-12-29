package com.ledgerbull.position.service;

import com.ledgerbull.position.client.ExecutionClient;
import com.ledgerbull.position.client.ExecutionFillsFetchResult;
import com.ledgerbull.position.repository.ProcessedFillRepository;
import com.ledgerbull.position.web.dto.IngestFillsResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

@Service
public class FillIngestionService {

    private static final Logger log = LoggerFactory.getLogger(FillIngestionService.class);
    /**
     * Re-read this many fill ids below the cursor each poll. Ids come from a sequence, and two
     * orders saved at the same time can commit out of id order; the overlap catches a late
     * commit. Re-read rows are dropped as duplicates by their key.
     */
    static final long CURSOR_OVERLAP = 500L;

    private final ExecutionClient executionClient;
    private final ProcessedFillWriter processedFillWriter;
    private final PositionService positionService;
    private final ProcessedFillRepository processedFillRepository;

    public FillIngestionService(
            ExecutionClient executionClient,
            ProcessedFillWriter processedFillWriter,
            PositionService positionService,
            ProcessedFillRepository processedFillRepository) {
        this.executionClient = executionClient;
        this.processedFillWriter = processedFillWriter;
        this.positionService = positionService;
        this.processedFillRepository = processedFillRepository;
    }

    /** Where the next read starts: from 0 while legacy rows need upgrading, else cursor minus overlap. */
    long nextAfterId() {
        if (processedFillRepository.existsByExecutionFillIdIsNull()) {
            return 0L;
        }
        return Math.max(0L, processedFillRepository.maxExecutionFillId() - CURSOR_OVERLAP);
    }

    public IngestFillsResponse ingestFills() {
        ExecutionFillsFetchResult fetchResult = executionClient.fetchFillsAfter(nextAfterId());
        if (!fetchResult.executionReachable()) {
            log.warn("Fill ingestion skipped: execution service unreachable");
            return new IngestFillsResponse(0, 0, 0, false);
        }
        IngestFillsResponse response = processedFillWriter.persistNewFills(fetchResult.fills());
        // Chain to recompute so positions + 5E post-trade monitor stay current after new fills.
        // No circular dependency: PositionService does not depend on FillIngestionService.
        if (response.ingested() > 0) {
            log.info(
                    "Ingested {} new fill(s) (seen={}, duplicates={}); recomputing positions",
                    response.ingested(),
                    response.seen(),
                    response.duplicates());
            positionService.recomputePositions();
        }
        return response;
    }
}
