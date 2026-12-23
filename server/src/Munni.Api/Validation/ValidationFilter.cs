using FluentValidation;

namespace Munni.Api.Validation;

public sealed class ValidationFilter<T> : IEndpointFilter where T : class
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var argument = context.Arguments.OfType<T>().FirstOrDefault();
        if (argument is null) return Results.BadRequest();

        var validator = context.HttpContext.RequestServices.GetRequiredService<IValidator<T>>();
        var result = await validator.ValidateAsync(argument, context.HttpContext.RequestAborted);
        if (result.IsValid) return await next(context);
        // a limit is answered in the shape the app reads for every limit (Sync/SyncLimits.cs), not as a validation problem
        if (result.Errors.Select(e => e.CustomState).OfType<LimitState>().FirstOrDefault() is { } limit)
        {
            context.HttpContext.RequestServices.GetRequiredService<ILogger<LimitState>>()
                .LogWarning("sync limit {Limit} reached: {Used} of {Max}", limit.Code, limit.Used, limit.Max);
            return Sync.SyncLimits.Refusal(limit.Code, limit.Max, limit.Used);
        }
        return Results.ValidationProblem(result.ToDictionary());
    }
}

/// <summary>A rule that holds a limit: the answer names it and its numbers.</summary>
public sealed record LimitState(string Code, long Max, long Used);

public static class ValidationFilterExtensions
{
    public static RouteHandlerBuilder WithValidation<T>(this RouteHandlerBuilder builder) where T : class =>
        builder.AddEndpointFilter(new ValidationFilter<T>());
}
