package com.ledgerbull.auth.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.ledgerbull.auth.config.AuthProperties;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.crypto.MACVerifier;
import com.nimbusds.jwt.SignedJWT;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;

class JwtIssuerTest {

    private static final String SECRET = AuthServiceTest.SECRET;

    @Test
    void tokenIsHs256WithExpectedClaims() throws Exception {
        Instant now = Instant.parse("2026-12-29T12:00:00Z");
        AuthProperties p = new AuthProperties(SECRET, "ledgerbull-auth", 60, "admin", "", true);
        JwtIssuer issuer = new JwtIssuer(p, Clock.fixed(now, ZoneOffset.UTC));

        SignedJWT jwt = SignedJWT.parse(issuer.issue("alice", "TRADER"));

        assertEquals(JWSAlgorithm.HS256, jwt.getHeader().getAlgorithm());
        assertTrue(jwt.verify(new MACVerifier(SECRET.getBytes(StandardCharsets.UTF_8))));
        assertEquals("ledgerbull-auth", jwt.getJWTClaimsSet().getIssuer());
        assertEquals("alice", jwt.getJWTClaimsSet().getSubject());
        assertEquals(List.of("TRADER"), jwt.getJWTClaimsSet().getStringListClaim("roles"));
        assertEquals(now.plusSeconds(3600), jwt.getJWTClaimsSet().getExpirationTime().toInstant());
    }

    @Test
    void otherSecretDoesNotVerify() throws Exception {
        AuthProperties p = new AuthProperties(SECRET, "ledgerbull-auth", 60, "admin", "", true);
        SignedJWT jwt = SignedJWT.parse(new JwtIssuer(p).issue("alice", "TRADER"));
        byte[] other = "another-secret-that-is-32-bytes-or-more".getBytes(StandardCharsets.UTF_8);
        assertFalse(jwt.verify(new MACVerifier(other)));
    }
}
