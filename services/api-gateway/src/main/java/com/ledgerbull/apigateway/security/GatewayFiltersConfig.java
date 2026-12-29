package com.ledgerbull.apigateway.security;

import java.time.Clock;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.security.SecurityProperties;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.core.StringRedisTemplate;

/** Both filters run right after Spring Security, so they can see who the caller is. */
@Configuration
@EnableConfigurationProperties(RateLimitProperties.class)
public class GatewayFiltersConfig {

    @Bean
    FilterRegistrationBean<RateLimitFilter> rateLimitFilter(StringRedisTemplate redis, RateLimitProperties limits) {
        FilterRegistrationBean<RateLimitFilter> reg =
                new FilterRegistrationBean<>(new RateLimitFilter(redis, limits, Clock.systemUTC()));
        reg.setOrder(SecurityProperties.DEFAULT_FILTER_ORDER + 10);
        return reg;
    }

    @Bean
    FilterRegistrationBean<IdentityHeadersFilter> identityHeadersFilter(
            @Value("${ledgerbull.security.internal-token:}") String internalToken) {
        FilterRegistrationBean<IdentityHeadersFilter> reg =
                new FilterRegistrationBean<>(new IdentityHeadersFilter(internalToken));
        reg.setOrder(SecurityProperties.DEFAULT_FILTER_ORDER + 20);
        return reg;
    }
}
