package com.ledgerbull.position;

import com.ledgerbull.position.client.ExecutionClient;
import com.ledgerbull.position.client.MarketPriceClient;
import com.ledgerbull.position.repository.LotRepository;
import com.ledgerbull.position.repository.PositionRepository;
import com.ledgerbull.position.repository.ProcessedFillRepository;
import com.ledgerbull.position.repository.RiskEventRepository;
import com.ledgerbull.position.repository.SymbolRiskStatusRepository;
import org.mockito.Mockito;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * Tests exclude DB/Redis autoconfiguration, so every repository (and the transaction manager)
 * the application context needs must be mocked here. Add a bean whenever a new repository or
 * client is introduced, or {@code contextLoads} fails.
 */
@TestConfiguration
public class PositionServiceTestConfiguration {

    @Bean
    @Primary
    ProcessedFillRepository processedFillRepository() {
        return Mockito.mock(ProcessedFillRepository.class);
    }

    @Bean
    @Primary
    PositionRepository positionRepository() {
        return Mockito.mock(PositionRepository.class);
    }

    @Bean
    @Primary
    LotRepository lotRepository() {
        return Mockito.mock(LotRepository.class);
    }

    @Bean
    @Primary
    ExecutionClient executionClient() {
        return Mockito.mock(ExecutionClient.class);
    }

    @Bean
    @Primary
    MarketPriceClient marketPriceClient() {
        return Mockito.mock(MarketPriceClient.class);
    }

    @Bean
    @Primary
    RiskEventRepository riskEventRepository() {
        return Mockito.mock(RiskEventRepository.class);
    }

    @Bean
    @Primary
    SymbolRiskStatusRepository symbolRiskStatusRepository() {
        return Mockito.mock(SymbolRiskStatusRepository.class);
    }

    /** Phase 12: the daily loss window store needs the database. */
    @Bean
    @Primary
    com.ledgerbull.position.risk.DailyLossWindow.Store dailyLossStore() {
        return Mockito.mock(com.ledgerbull.position.risk.DailyLossWindow.Store.class);
    }

    /** No DataSource in tests, so no auto-configured transaction manager either. */
    @Bean
    @Primary
    PlatformTransactionManager transactionManager() {
        return Mockito.mock(PlatformTransactionManager.class);
    }
}
