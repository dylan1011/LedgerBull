package com.ledgerbull.position.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ledgerbull.position.client.dto.ExecutionIngestFill;
import com.ledgerbull.position.entity.ProcessedFillEntity;
import com.ledgerbull.position.repository.ProcessedFillRepository;
import com.ledgerbull.position.web.dto.IngestFillsResponse;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

/** Trade records keyed by execution fill id; identical records stay separate; legacy rows upgrade. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class ProcessedFillWriterTest {

    @Mock
    private ProcessedFillRepository repository;

    private ProcessedFillWriter writer;
    private final List<ProcessedFillEntity> saved = new ArrayList<>();

    @BeforeEach
    void setUp() {
        writer = new ProcessedFillWriter(repository);
        when(repository.findAllBySourceFillIdIn(anyCollection())).thenReturn(List.of());
        when(repository.existsByExecutionFillIdIsNull()).thenReturn(false);
        when(repository.save(any(ProcessedFillEntity.class))).thenAnswer(inv -> {
            ProcessedFillEntity e = inv.getArgument(0);
            saved.add(e);
            return e;
        });
    }

    private static ExecutionIngestFill record(long id) {
        // Same taker, maker, price and quantity every time: only the id differs.
        return new ExecutionIngestFill(id, "7", "3", "BTC-USD", 105.0, 2L, "BUY", "2026-12-28T12:00:00Z");
    }

    @Test
    void identicalTradeRecordsWithDifferentIdsAreBothSaved() {
        IngestFillsResponse r = writer.persistNewFills(List.of(record(10), record(11)));

        assertEquals(2, r.ingested());
        assertEquals(0, r.duplicates());
        assertEquals("fill:10", saved.get(0).getSourceFillId());
        assertEquals(11L, saved.get(1).getExecutionFillId());
    }

    @Test
    void knownIdsAreDuplicates() {
        ProcessedFillEntity known = new ProcessedFillEntity();
        known.setSourceFillId("fill:10");
        when(repository.findAllBySourceFillIdIn(anyCollection())).thenReturn(List.of(known));

        IngestFillsResponse r = writer.persistNewFills(List.of(record(10), record(11), record(11)));

        assertEquals(2, r.seen());
        assertEquals(1, r.ingested());
        assertEquals(1, r.duplicates());
    }

    @Test
    void legacyCompositeRowIsUpgradedNotDoubleCounted() {
        ProcessedFillEntity legacy = new ProcessedFillEntity();
        legacy.setSourceFillId("composite:7|3|BTC-USD|10500|2");
        when(repository.existsByExecutionFillIdIsNull()).thenReturn(true);
        when(repository.findFirstBySourceFillIdAndExecutionFillIdIsNull("composite:7|3|BTC-USD|10500|2"))
                .thenReturn(Optional.of(legacy))
                .thenReturn(Optional.empty());

        // Two identical records: before Phase 7 they collapsed into one legacy row.
        IngestFillsResponse r = writer.persistNewFills(List.of(record(10), record(11)));

        assertEquals(1, r.ingested()); // the one the composite key had lost
        assertEquals(1, r.duplicates()); // the legacy row, now upgraded
        assertEquals("fill:10", legacy.getSourceFillId());
        assertEquals(10L, legacy.getExecutionFillId());
        ArgumentCaptor<ProcessedFillEntity> captor = ArgumentCaptor.forClass(ProcessedFillEntity.class);
        verify(repository, times(2)).save(captor.capture());
        assertEquals("fill:11", captor.getAllValues().get(1).getSourceFillId());
    }

    @Test
    void noLegacyLookupWhenNoLegacyRows() {
        writer.persistNewFills(List.of(record(10)));
        verify(repository, never()).findFirstBySourceFillIdAndExecutionFillIdIsNull(anyString());
    }
}
