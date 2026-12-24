# Multi-stage build for the sync API — arch-agnostic: CI builds it
# natively per platform (amd64 NAS, arm64 Pi) and merges the manifest
FROM mcr.microsoft.com/dotnet/sdk:11.0-alpine AS build
WORKDIR /src
COPY src/Munni.Api/Munni.Api.csproj src/Munni.Api/
# restore reads every referenced project file before the sources arrive
COPY src/Munni.Currency/Munni.Currency.csproj src/Munni.Currency/
RUN dotnet restore src/Munni.Api/Munni.Api.csproj
COPY src/ src/
RUN dotnet publish src/Munni.Api/Munni.Api.csproj -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:11.0-alpine
RUN apk add --no-cache icu-libs
ENV DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=false
WORKDIR /app
COPY --from=build /app .
USER app
EXPOSE 8080
ENTRYPOINT ["dotnet", "Munni.Api.dll"]
