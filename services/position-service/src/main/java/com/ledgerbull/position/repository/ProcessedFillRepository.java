package com.ledgerbull.position.repository;

import com.ledgerbull.position.entity.ProcessedFillEntity;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface ProcessedFillRepository extends JpaRepository<ProcessedFillEntity, Long> {

    boolean existsBySourceFillId(String sourceFillId);

    List<ProcessedFillEntity> findBySymbol(String symbol);

    List<ProcessedFillEntity> findAllByOrderByIngestedAtDesc();

    List<ProcessedFillEntity> findAllByOrderByIdAsc();

    List<ProcessedFillEntity> findAllBySourceFillIdIn(Collection<String> sourceFillIds);

    /** True while any pre-Phase 7 row (composite key, no execution fill id) is left. */
    boolean existsByExecutionFillIdIsNull();

    Optional<ProcessedFillEntity> findFirstBySourceFillIdAndExecutionFillIdIsNull(String sourceFillId);

    /** Highest execution fill id ingested so far (0 when none). Ingestion cursor. */
    @Query("select coalesce(max(p.executionFillId), 0L) from ProcessedFillEntity p")
    long maxExecutionFillId();
}
