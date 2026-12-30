package com.ledgerbull.execution;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.IOException;
import java.net.ServerSocket;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
@Import(ExecutionServiceTestConfiguration.class)
@TestPropertySource(properties = {
        "matching-engine.host=127.0.0.1",
        "eureka.client.enabled=false",
        "eureka.client.register-with-eureka=false",
        "eureka.client.fetch-registry=false"
})
class EngineUnavailableIntegrationTest {

    /**
     * A port that is free right now, so the engine connection is refused at once (503). A fixed
     * port like 59999 can be taken by something else on a busy machine; if that something accepts
     * the connection but never speaks gRPC, the call runs into the deadline instead (504).
     */
    @DynamicPropertySource
    static void closedEnginePort(DynamicPropertyRegistry registry) throws IOException {
        int port;
        try (ServerSocket socket = new ServerSocket(0)) {
            port = socket.getLocalPort();
        }
        int closed = port;
        registry.add("matching-engine.port", () -> closed);
    }

    @Autowired
    private MockMvc mockMvc;

    @Test
    void returns503WhenEngineUnreachable() throws Exception {
        mockMvc.perform(post("/api/execution/orders")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"order_id":"1","symbol":"BTC-USD","side":"SELL","type":"LIMIT","price":105,"quantity":5}
                                """))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.error").value("matching engine unreachable"));
    }
}
