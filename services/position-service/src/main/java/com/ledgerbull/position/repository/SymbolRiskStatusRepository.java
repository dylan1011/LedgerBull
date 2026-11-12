package com.ledgerbull.position.repository;

import com.ledgerbull.position.entity.SymbolRiskStatusEntity;
import org.springframework.data.jpa.repository.JpaRepository;

public interface SymbolRiskStatusRepository extends JpaRepository<SymbolRiskStatusEntity, String> {
}
