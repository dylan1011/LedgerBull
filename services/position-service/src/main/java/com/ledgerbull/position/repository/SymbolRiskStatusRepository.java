package com.ledgerbull.position.repository;

import com.ledgerbull.position.entity.SymbolRiskStatusEntity;
import org.springframework.data.jpa.repository.JpaRepository;

public interface SymbolRiskStatusRepository extends JpaRepository<SymbolRiskStatusEntity, String> {

    /** Phase 10: how many symbols are halted right now (gauge ledgerbull_risk_symbols_killed). */
    long countByStatus(String status);
}
