using ShopConnector.Adapters.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

public sealed class ChangedDocumentTests
{
    // a single row cannot tell an odd amount from a moved shape, so it is kept: a one-line receipt must not end a run
    [Theory]
    [InlineData(new int[0], false)]
    [InlineData(new[] { 0 }, false)]
    [InlineData(new[] { 0, 0 }, true)]
    [InlineData(new[] { 0, 5 }, false)]
    [InlineData(new[] { 5 }, false)]
    public void Only_several_rows_with_nothing_readable_among_them_are_a_changed_document(int[] rows, bool changed)
    {
        Assert.Equal(changed, ChangedDocument.NoneReadable(rows, row => row != 0));
    }
}
