package com.ledgerbull.auth.service;

import com.ledgerbull.auth.config.AuthProperties;
import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/** Signs short-lived HS256 access tokens: iss, sub (username), roles, iat, exp, jti. */
@Component
public class JwtIssuer {

    private final MACSigner signer;
    private final AuthProperties props;
    private final Clock clock;

    @Autowired
    public JwtIssuer(AuthProperties props) {
        this(props, Clock.systemUTC());
    }

    JwtIssuer(AuthProperties props, Clock clock) {
        this.props = props;
        this.clock = clock;
        try {
            this.signer = new MACSigner(props.jwtSecret().getBytes(StandardCharsets.UTF_8));
        } catch (JOSEException ex) {
            throw new IllegalStateException("bad JWT secret", ex);
        }
    }

    public long ttlSeconds() {
        return props.tokenTtlMinutes() * 60L;
    }

    public String issue(String username, String role) {
        Instant now = clock.instant();
        JWTClaimsSet claims = new JWTClaimsSet.Builder()
                .issuer(props.issuer())
                .subject(username)
                .claim("roles", List.of(role))
                .issueTime(Date.from(now))
                .expirationTime(Date.from(now.plusSeconds(ttlSeconds())))
                .jwtID(UUID.randomUUID().toString())
                .build();
        SignedJWT jwt = new SignedJWT(new JWSHeader(JWSAlgorithm.HS256), claims);
        try {
            jwt.sign(signer);
        } catch (JOSEException ex) {
            throw new IllegalStateException("could not sign token", ex);
        }
        return jwt.serialize();
    }
}
