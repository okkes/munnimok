using Xunit.Sdk;
using Xunit.v3;

// One host, one Sqlite file, one provider_status table. The kill-switch test
// pauses a provider for real, so classes running concurrently would see each
// other's state rather than their own.
[assembly: Parallelization(Mode = ParallelMode.None)]
