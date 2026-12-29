package com.ledgerbull.apigateway.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Collectors;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Runs after the JWT check. Removes headers a client must never set itself, then adds the
 * internal service token and who the caller is, so backend services can trust them:
 * {@code X-Internal-Token}, {@code X-Auth-User}, {@code X-Auth-Roles}. The client's
 * {@code Authorization} header is not passed on (backends do not need the JWT).
 */
public class IdentityHeadersFilter extends OncePerRequestFilter {

    public static final String INTERNAL_TOKEN = "X-Internal-Token";
    public static final String AUTH_USER = "X-Auth-User";
    public static final String AUTH_ROLES = "X-Auth-Roles";
    static final Set<String> STRIPPED = Set.of(
            INTERNAL_TOKEN.toLowerCase(Locale.ROOT),
            AUTH_USER.toLowerCase(Locale.ROOT),
            AUTH_ROLES.toLowerCase(Locale.ROOT),
            "authorization");

    private final String internalToken;

    public IdentityHeadersFilter(String internalToken) {
        this.internalToken = internalToken == null ? "" : internalToken;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        Map<String, String> added = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
        if (!internalToken.isEmpty()) {
            added.put(INTERNAL_TOKEN, internalToken);
        }
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.isAuthenticated() && !"anonymousUser".equals(auth.getName())) {
            added.put(AUTH_USER, auth.getName());
            added.put(AUTH_ROLES, auth.getAuthorities().stream()
                    .map(GrantedAuthority::getAuthority)
                    .map(a -> a.startsWith("ROLE_") ? a.substring(5) : a)
                    .collect(Collectors.joining(",")));
        }
        chain.doFilter(new Wrapper(request, added), response);
    }

    static final class Wrapper extends HttpServletRequestWrapper {

        private final Map<String, String> added;

        Wrapper(HttpServletRequest request, Map<String, String> added) {
            super(request);
            this.added = added;
        }

        private static boolean stripped(String name) {
            return name != null && STRIPPED.contains(name.toLowerCase(Locale.ROOT));
        }

        @Override
        public String getHeader(String name) {
            if (added.containsKey(name)) {
                return added.get(name);
            }
            return stripped(name) ? null : super.getHeader(name);
        }

        @Override
        public Enumeration<String> getHeaders(String name) {
            if (added.containsKey(name)) {
                return Collections.enumeration(List.of(added.get(name)));
            }
            return stripped(name) ? Collections.emptyEnumeration() : super.getHeaders(name);
        }

        @Override
        public Enumeration<String> getHeaderNames() {
            List<String> names = new ArrayList<>();
            Enumeration<String> original = super.getHeaderNames();
            while (original != null && original.hasMoreElements()) {
                String n = original.nextElement();
                if (!stripped(n)) {
                    names.add(n);
                }
            }
            names.addAll(added.keySet());
            return Collections.enumeration(names);
        }
    }
}
