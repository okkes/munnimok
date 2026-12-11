using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Security;
using Microsoft.EntityFrameworkCore;

namespace Connector.Kit.Hosting.Data;

// the three columns that hold what a person typed or what signs them in: a sign-in's inputs, a run's session material and
// a challenge's answer; sealed when written, opened only where a run is handed its work
public sealed class RowSecrets(RowSecretCodec codec)
{
    private static readonly IReadOnlyDictionary<string, string> NoInputs =
        new Dictionary<string, string>(StringComparer.Ordinal);

    public string? SealInputs(string jobId, string sessionId, IReadOnlyDictionary<string, string>? inputs) =>
        inputs is null ? null : codec.Seal(ConnectorJson.Serialize(inputs), Inputs(jobId, sessionId));

    public IReadOnlyDictionary<string, string> OpenInputs(JobRow job)
    {
        ArgumentNullException.ThrowIfNull(job);
        return job.InputsJson is null
            ? NoInputs
            : ConnectorJson.DeserializeOr(codec.Open(job.InputsJson, Inputs(job.Id, job.SessionId)), NoInputs);
    }

    public string? SealMaterial(string jobId, string sessionId, SessionMaterial? material) =>
        material is null ? null : codec.Seal(ConnectorJson.Serialize(material), Material(jobId, sessionId));

    public SessionMaterial? OpenMaterial(JobRow job)
    {
        ArgumentNullException.ThrowIfNull(job);
        return job.MaterialJson is null
            ? null
            : ConnectorJson.Deserialize<SessionMaterial>(codec.Open(job.MaterialJson, Material(job.Id, job.SessionId)));
    }

    public string SealAnswer(ChallengeRow challenge, string value)
    {
        ArgumentNullException.ThrowIfNull(challenge);
        return codec.Seal(value, Answer(challenge.Id, challenge.JobId));
    }

    public string OpenAnswer(ChallengeRow challenge)
    {
        ArgumentNullException.ThrowIfNull(challenge);
        return challenge.AnswerValue is null ? string.Empty : codec.Open(challenge.AnswerValue, Answer(challenge.Id, challenge.JobId));
    }

    // rows written before values were sealed hold them as typed: sealed in place before the service takes work, bound to
    // their own rows, so a run in flight goes on and nothing typed stays readable; only live runs hold any, so few rows
    public async Task<int> SealLeftoversAsync(ConnectorDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);

        var jobs = (await db.Jobs.Where(j => j.InputsJson != null || j.MaterialJson != null).ToListAsync(ct))
            .Where(j => IsLeftover(j.InputsJson) || IsLeftover(j.MaterialJson))
            .ToList();

        foreach (var job in jobs)
        {
            if (IsLeftover(job.InputsJson)) job.InputsJson = codec.Seal(job.InputsJson!, Inputs(job.Id, job.SessionId));
            if (IsLeftover(job.MaterialJson)) job.MaterialJson = codec.Seal(job.MaterialJson!, Material(job.Id, job.SessionId));
        }

        var answers = (await db.Challenges.Where(c => c.AnswerValue != null).ToListAsync(ct))
            .Where(c => IsLeftover(c.AnswerValue))
            .ToList();

        foreach (var challenge in answers) challenge.AnswerValue = codec.Seal(challenge.AnswerValue!, Answer(challenge.Id, challenge.JobId));

        await db.SaveChangesAsync(ct);
        return jobs.Count + answers.Count;
    }

    private static bool IsLeftover(string? value) => value is not null && !RowSecretCodec.IsSealed(value);

    private static RowSecretBinding Inputs(string jobId, string sessionId) => new("jobs", "inputs", jobId, sessionId);

    private static RowSecretBinding Material(string jobId, string sessionId) => new("jobs", "material", jobId, sessionId);

    private static RowSecretBinding Answer(string challengeId, string jobId) => new("challenges", "answer", challengeId, jobId);
}
