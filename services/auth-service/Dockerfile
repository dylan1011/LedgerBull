# LedgerBull auth-service. Build context: services/ (so shared files like the engine proto are in reach).
#   docker build -f services/auth-service/Dockerfile services

# --- Build stage ---
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /build/auth-service
COPY auth-service/pom.xml .
RUN mvn -q -B dependency:go-offline
COPY auth-service/src ./src
RUN mvn -q -B -DskipTests package

# --- Runtime stage ---
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /build/auth-service/target/*.jar /tmp/jars/
# Keep only the runnable jar (Boot also writes a "-plain" jar).
RUN find /tmp/jars -name '*.jar' ! -name '*-plain.jar' -exec mv {} /app/app.jar \; && rm -rf /tmp/jars
# Pull patched OS packages (glibc, shadow) on top of the base image.
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*
# Non-root (Trivy DS-0002). The heap follows the container's memory limit.
RUN useradd -r -u 1001 -g root appuser && chown -R appuser:root /app
USER appuser
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=70 -XX:+ExitOnOutOfMemoryError"
EXPOSE 8085
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
