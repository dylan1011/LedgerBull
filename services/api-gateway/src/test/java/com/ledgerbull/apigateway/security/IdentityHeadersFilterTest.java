package com.ledgerbull.apigateway.security;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

class IdentityHeadersFilterTest {

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private static HttpServletRequest run(MockHttpServletRequest in) throws Exception {
        AtomicReference<HttpServletRequest> seen = new AtomicReference<>();
        new IdentityHeadersFilter("real-token")
                .doFilter(in, new MockHttpServletResponse(), (req, res) -> seen.set((HttpServletRequest) req));
        return seen.get();
    }

    @Test
    void clientCannotForgeIdentityOrInternalToken() throws Exception {
        MockHttpServletRequest in = new MockHttpServletRequest("GET", "/api/positions");
        in.addHeader("X-Internal-Token", "forged");
        in.addHeader("X-Auth-User", "admin");
        in.addHeader("X-Auth-Roles", "ADMIN");
        in.addHeader("Authorization", "Bearer abc");
        in.addHeader("Accept", "application/json");

        HttpServletRequest out = run(in);

        assertEquals("real-token", out.getHeader("X-Internal-Token"));
        assertNull(out.getHeader("X-Auth-User"));
        assertNull(out.getHeader("Authorization"));
        assertEquals("application/json", out.getHeader("Accept"));
        List<String> names = Collections.list(out.getHeaderNames());
        assertFalse(names.stream().anyMatch(n -> n.equalsIgnoreCase("authorization")));
        assertEquals(1, Collections.list(out.getHeaders("x-internal-token")).size());
    }

    @Test
    void signedInUserIsPassedOn() throws Exception {
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                "alice", null, List.of(new SimpleGrantedAuthority("ROLE_TRADER"))));
        HttpServletRequest out = run(new MockHttpServletRequest("GET", "/api/positions"));
        assertEquals("alice", out.getHeader("X-Auth-User"));
        assertEquals("TRADER", out.getHeader("X-Auth-Roles"));
    }
}
