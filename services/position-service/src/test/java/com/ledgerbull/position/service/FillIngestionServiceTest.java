package com.ledgerbull.position.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ledgerbull.position.client.ExecutionClient;
import com.ledgerbull.position.client.ExecutionFillsFetchResult;
import com.ledgerbull.position.repository.ProcessedFillRepository;
import com.ledgerbull.position.web.dto.IngestFillsResponse;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

/** Incremental read: cursor with overlap, full read while legacy rows remain, fail on unreachable. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class FillIngestionServiceTest {

    @Mock
    private ExecutionClient executionClient;

    @Mock
    private ProcessedFillWriter writer;

    @Mock
    private PositionService positionService;

    @Mock
    private ProcessedFillRepository repository;

    private FillIngestionService service;

    @BeforeEach
    void setUp() {
        service = new FillIngestionService(executionClient, writer, positionService, repository);
    }

    @Test
    void cursorStartsBelowHighestIdByOverlap() {
        when(repository.existsByExecutionFillIdIsNull()).thenReturn(false);
        when(repository.maxExecutionFillId()).thenReturn(2_000L);
        assertEquals(1_500L, service.nextAfterId());
    }

    @Test
    void cursorNeverNegative() {
        when(repository.existsByExecutionFillIdIsNull()).thenReturn(false);
        when(repository.maxExecutionFillId()).thenReturn(30L);
        assertEquals(0L, service.nextAfterId());
    }

    @Test
    void fullReadWhileLegacyRowsRemain() {
        when(repository.existsByExecutionFillIdIsNull()).thenReturn(true);
        when(repository.maxExecutionFillId()).thenReturn(9_000L);
        assertEquals(0L, service.nextAfterId());
    }

    @Test
    void unreachableExecutionSkipsWriteAndRecompute() {
        when(executionClient.fetchFillsAfter(0L)).thenReturn(ExecutionFillsFetchResult.unreachable());

        IngestFillsResponse r = service.ingestFills();

        assertFalse(r.executionReachable());
        verify(writer, never()).persistNewFills(anyList());
        verify(positionService, never()).recomputePositions();
    }
}
