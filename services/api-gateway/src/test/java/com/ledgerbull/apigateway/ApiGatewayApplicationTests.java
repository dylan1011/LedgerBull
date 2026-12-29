package com.ledgerbull.apigateway;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/** Security rules at the gateway: who gets 401, who gets 403. No backend is called. */
@SpringBootTest(properties = {
        "server.ssl.enabled=false",
        "ledgerbull.security.jwt-secret=" + ApiGatewayApplicationTests.SECRET,
        "ledgerbull.security.internal-token=test-internal-token",
        "ledgerbull.ratelimit.enabled=false"
})
@AutoConfigureMockMvc
class ApiGatewayApplicationTests {

    static final String SECRET = "test-secret-that-is-at-least-32-bytes-long";

    @Autowired
    private MockMvc mvc;

    @MockitoBean
    private StringRedisTemplate redis;

    static String token(String user, String role, String secret, String issuer, Instant exp) throws Exception {
        JWTClaimsSet claims = new JWTClaimsSet.Builder()
                .issuer(issuer)
                .subject(user)
                .claim("roles", List.of(role))
                .issueTime(Date.from(Instant.now().minusSeconds(5)))
                .expirationTime(Date.from(exp))
                .build();
        SignedJWT jwt = new SignedJWT(new JWSHeader(JWSAlgorithm.HS256), claims);
        jwt.sign(new MACSigner(secret.getBytes(StandardCharsets.UTF_8)));
        return "Bearer " + jwt.serialize();
    }

    static String valid(String role) throws Exception {
        return token("alice", role, SECRET, "ledgerbull-auth", Instant.now().plusSeconds(600));
    }

    @Test
    void contextLoads() {
    }

    @Test
    void noTokenIs401() throws Exception {
        mvc.perform(get("/api/positions")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/execution/orders")).andExpect(status().isUnauthorized());
    }

    @Test
    void validTokenPassesSecurity() throws Exception {
        // No route matches /api/nothing-here, so a 404 proves the JWT was accepted.
        mvc.perform(get("/api/nothing-here").header("Authorization", valid("TRADER")))
                .andExpect(status().isNotFound());
    }

    @Test
    void badTokensAre401() throws Exception {
        String wrongSecret = token("alice", "TRADER", "another-secret-that-is-32-bytes-or-more",
                "ledgerbull-auth", Instant.now().plusSeconds(600));
        String wrongIssuer = token("alice", "TRADER", SECRET, "someone-else", Instant.now().plusSeconds(600));
        String expired = token("alice", "TRADER", SECRET, "ledgerbull-auth", Instant.now().minusSeconds(600));
        for (String t : List.of(wrongSecret, wrongIssuer, expired, "Bearer not-a-jwt")) {
            mvc.perform(get("/api/nothing-here").header("Authorization", t)).andExpect(status().isUnauthorized());
        }
    }

    @Test
    void adminOnlyActionsAre403ForTraders() throws Exception {
        String trader = valid("TRADER");
        mvc.perform(post("/api/positions/BTC-USD/risk/reset").header("Authorization", trader))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/strategy/run-once").header("Authorization", trader))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/positions/recompute").header("Authorization", trader))
                .andExpect(status().isForbidden());
    }
}
