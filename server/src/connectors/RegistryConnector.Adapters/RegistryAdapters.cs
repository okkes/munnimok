using Connector.Kit.Adapters;
using RegistryConnector.Adapters.Bkr;
using RegistryConnector.Adapters.Duo;
using RegistryConnector.Adapters.Mock;

namespace RegistryConnector.Adapters;

// a registry holds an official record ABOUT you; a pension or student-debt balance belongs here, not in a new service
// providers are code, not rows: only a provider's health is state
public static class RegistryAdapters
{
    // with the stand-ins: the only providers exercisable end to end without an account
    public static IReadOnlyList<IProviderAdapter> All(
        RegistryAdapterOptions? options = null, TimeProvider? time = null) =>
        [.. Real(options, time), .. MockRegistryAdapters.All(time)];

    /// what a host registers: the stand-ins accept any sign-in and hand out made-up records, so they are added only where
    /// the environment's settings ask for them
    public static IReadOnlyList<IProviderAdapter> Hosted(bool standIns, RegistryAdapterOptions? options = null, TimeProvider? time = null) =>
        standIns ? All(options, time) : Real(options, time);

    public static IReadOnlyList<IProviderAdapter> Real(
        RegistryAdapterOptions? options = null, TimeProvider? time = null)
    {
        var settings = options ?? new RegistryAdapterOptions();

        return [new BkrAdapter(settings.Bkr, time), new DuoAdapter(settings.Duo, time)];
    }
}

// every provider fact that may need correcting, bindable: an operator edit is a deploy, not a release
public sealed class RegistryAdapterOptions
{
    public BkrOptions? Bkr { get; set; }

    public DuoOptions? Duo { get; set; }
}
