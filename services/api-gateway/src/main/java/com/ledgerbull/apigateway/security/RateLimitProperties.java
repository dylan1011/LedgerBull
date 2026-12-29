package com.ledgerbull.apigateway.security;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "ledgerbull.ratelimit")
public record RateLimitProperties(boolean enabled, int ordersPerMinute, int apiPerMinute, int authPerMinute) {
}
