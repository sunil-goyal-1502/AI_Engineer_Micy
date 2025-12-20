using System.Reflection;
using System.Text.Json;
using Microsoft.Azure.Monitoring.DGrep.SDK;
using Microsoft.Azure.Monitoring.DGrep.DataContracts.External;

namespace Micy.DGrepHelper;

internal static class Program
{
	private static readonly JsonSerializerOptions JsonOptions = new()
	{
		WriteIndented = true,
		PropertyNamingPolicy = JsonNamingPolicy.CamelCase
	};

	private sealed record QueryRowSetArgs(
		string DGrepEndpoint,
		string AccessToken,
		string? TenantId,
		Uri? MdsEndpoint,
		string EventNamespace,
		string EventNameRegex,
		DateTimeOffset StartTime,
		DateTimeOffset EndTime,
		string ServerQuery,
		QueryType ServerQueryType,
		int MaxRowCount
	);

	private static void PrintHelp()
	{
		Console.WriteLine(
			"Micy.DGrepHelper\n\n" +
			"Commands:\n" +
			"  dump-api\t\tDumps public DGrep SDK API surface as JSON\n" +
			"  query-rowset\tRuns a DGrep query and prints a JSON RowSetResult\n\n" +
			"query-rowset args:\n" +
			"  --endpoint <uri>\tDGrep endpoint (or env MICY_DGREP_ENDPOINT)\n" +
			"  --token <token>\tAAD access token (or env MICY_DGREP_ACCESS_TOKEN)\n" +
			"  --tenant <tenantId>\tTenant id (optional; also env MICY_DGREP_TENANT_ID)\n" +
			"  --mds <uri>\t\tMDS endpoint (optional; also env MICY_DGREP_MDS_ENDPOINT)\n" +
			"  --namespace <name>\tEvent namespace (required; also env MICY_DGREP_NAMESPACE)\n" +
			"  --nameRegex <regex>\tEvent name regex (optional; also env MICY_DGREP_NAME_REGEX; default .*)\n" +
			"  --start <isoUtc>\tStart time (ISO 8601, e.g. 2025-12-20T00:00:00Z)\n" +
			"  --end <isoUtc>\tEnd time (ISO 8601, e.g. 2025-12-20T01:00:00Z)\n" +
			"  --query <text>\tServerQuery text\n" +
			"  --queryType <name>\tQueryType enum name (defaults to Kusto)\n" +
			"  --maxRows <n>\tMaxRowCount (defaults to 2000)\n"
		);
	}

	private static string? GetArgValue(string[] args, string name)
	{
		for (var i = 0; i < args.Length; i++)
		{
			if (!args[i].Equals(name, StringComparison.OrdinalIgnoreCase))
			{
				continue;
			}
			if (i + 1 >= args.Length)
			{
				return null;
			}
			return args[i + 1];
		}
		return null;
	}

	private static DateTimeOffset ParseDateTimeOffset(string raw, string argName)
	{
		if (!DateTimeOffset.TryParse(raw, null, System.Globalization.DateTimeStyles.AssumeUniversal, out var dto))
		{
			throw new ArgumentException($"Invalid {argName}: '{raw}'. Expected ISO 8601 timestamp.");
		}
		return dto.ToUniversalTime();
	}

	private static int ParseInt(string raw, int defaultValue)
	{
		if (string.IsNullOrWhiteSpace(raw))
		{
			return defaultValue;
		}
		return int.TryParse(raw, out var value) ? value : defaultValue;
	}

	private static QueryType ParseQueryType(string? raw)
	{
		if (string.IsNullOrWhiteSpace(raw))
		{
			// Default to the enum's 0 value; callers can explicitly pass --queryType.
			return (QueryType)0;
		}
		if (Enum.TryParse<QueryType>(raw, ignoreCase: true, out var parsed))
		{
			return parsed;
		}
		throw new ArgumentException($"Unknown queryType '{raw}'.");
	}

	private static Uri? ParseUri(string? raw)
	{
		if (string.IsNullOrWhiteSpace(raw))
		{
			return null;
		}
		return new Uri(raw, UriKind.Absolute);
	}

	private static QueryRowSetArgs ParseQueryRowSetArgs(string[] args)
	{
		var endpoint = GetArgValue(args, "--endpoint") ?? Environment.GetEnvironmentVariable("MICY_DGREP_ENDPOINT");
		var token = GetArgValue(args, "--token") ?? Environment.GetEnvironmentVariable("MICY_DGREP_ACCESS_TOKEN");
		var tenantId = GetArgValue(args, "--tenant") ?? Environment.GetEnvironmentVariable("MICY_DGREP_TENANT_ID");
		var mds = GetArgValue(args, "--mds") ?? Environment.GetEnvironmentVariable("MICY_DGREP_MDS_ENDPOINT");
		var eventNamespace = GetArgValue(args, "--namespace") ?? Environment.GetEnvironmentVariable("MICY_DGREP_NAMESPACE");
		var eventNameRegex = GetArgValue(args, "--nameRegex") ?? Environment.GetEnvironmentVariable("MICY_DGREP_NAME_REGEX");
		var startRaw = GetArgValue(args, "--start");
		var endRaw = GetArgValue(args, "--end");
		var query = GetArgValue(args, "--query");
		var queryTypeRaw = GetArgValue(args, "--queryType");
		var maxRowsRaw = GetArgValue(args, "--maxRows");

		if (string.IsNullOrWhiteSpace(endpoint))
		{
			throw new ArgumentException("Missing --endpoint (or env MICY_DGREP_ENDPOINT)");
		}
		if (string.IsNullOrWhiteSpace(token))
		{
			throw new ArgumentException("Missing --token (or env MICY_DGREP_ACCESS_TOKEN)");
		}
		if (string.IsNullOrWhiteSpace(startRaw))
		{
			throw new ArgumentException("Missing --start");
		}
		if (string.IsNullOrWhiteSpace(endRaw))
		{
			throw new ArgumentException("Missing --end");
		}
		if (string.IsNullOrWhiteSpace(query))
		{
			throw new ArgumentException("Missing --query");
		}
		if (string.IsNullOrWhiteSpace(eventNamespace))
		{
			throw new ArgumentException("Missing --namespace (or env MICY_DGREP_NAMESPACE)");
		}
		if (string.IsNullOrWhiteSpace(eventNameRegex))
		{
			eventNameRegex = ".*";
		}

		var mdsEndpoint = ParseUri(mds);
		if (mdsEndpoint is null)
		{
			throw new ArgumentException("Missing --mds (or env MICY_DGREP_MDS_ENDPOINT)");
		}

		var start = ParseDateTimeOffset(startRaw, "--start");
		var end = ParseDateTimeOffset(endRaw, "--end");
		if (end <= start)
		{
			throw new ArgumentException("--end must be after --start");
		}

		var maxRows = ParseInt(maxRowsRaw ?? string.Empty, 2000);
		if (maxRows <= 0)
		{
			maxRows = 2000;
		}

		return new QueryRowSetArgs(
			DGrepEndpoint: endpoint,
			AccessToken: token,
			TenantId: string.IsNullOrWhiteSpace(tenantId) ? null : tenantId,
			MdsEndpoint: mdsEndpoint,
			EventNamespace: eventNamespace,
			EventNameRegex: eventNameRegex,
			StartTime: start,
			EndTime: end,
			ServerQuery: query,
			ServerQueryType: ParseQueryType(queryTypeRaw),
			MaxRowCount: maxRows
		);
	}

	private static object ToRowSetJson(RowSet rowSet, int maxRows)
	{
		var columns = rowSet.ColumnDefinitions?.Keys?.OrderBy(k => k, StringComparer.Ordinal).ToArray() ?? Array.Empty<string>();
		var rows = rowSet.Rows?.Take(Math.Max(0, maxRows)).Select(r => (object)r).ToArray() ?? Array.Empty<object>();

		return new
		{
			columns,
			startIndex = rowSet.StartIndex,
			nextStartIndex = rowSet.NextStartIndex,
			isLastRange = rowSet.IsLastRange,
			totalCount = rowSet.TotalCount,
			rowCount = rows.Length,
			rows
		};
	}

	public static int Main(string[] args)
	{
		try
		{
			if (args.Length == 0 || args[0] is "--help" or "-h")
			{
				PrintHelp();
				return 0;
			}

			if (args[0].Equals("dump-api", StringComparison.OrdinalIgnoreCase))
			{
				// Load the DGrep SDK assembly by name (we reference it via PackageReference).
				var asm = Assembly.Load("Microsoft.Azure.Monitoring.DGrep.SDK");

				var model = new
				{
					assembly = asm.FullName,
					types = asm.GetExportedTypes()
						.OrderBy(t => t.FullName, StringComparer.Ordinal)
						.Select(t => new
						{
							name = t.FullName,
							kind = t.IsInterface ? "interface" : (t.IsEnum ? "enum" : (t.IsValueType ? "struct" : "class")),
							constructors = t.GetConstructors(BindingFlags.Public | BindingFlags.Instance)
								.Select(c => new
								{
									signature = $"{t.Name}({string.Join(", ", c.GetParameters().Select(p => $"{p.ParameterType.Name} {p.Name}"))})"
								}),
							methods = t.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.Static)
								.Where(m => !m.IsSpecialName)
								.OrderBy(m => m.Name, StringComparer.Ordinal)
								.Select(m => new
								{
									name = m.Name,
									isStatic = m.IsStatic,
									returns = m.ReturnType.FullName,
									parameters = m.GetParameters().Select(p => new { name = p.Name, type = p.ParameterType.FullName })
								}),
							properties = t.GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.Static)
								.OrderBy(p => p.Name, StringComparer.Ordinal)
								.Select(p => new
								{
									name = p.Name,
									isStatic = (p.GetMethod?.IsStatic ?? false),
									type = p.PropertyType.FullName,
									canRead = p.CanRead,
									canWrite = p.CanWrite
								})
						})
				};

				Console.WriteLine(JsonSerializer.Serialize(model, JsonOptions));
				return 0;
			}

			if (args[0].Equals("query-rowset", StringComparison.OrdinalIgnoreCase))
			{
				try
				{
					var parsed = ParseQueryRowSetArgs(args);
					using var client = new DGrepClient(new Uri(parsed.DGrepEndpoint, UriKind.Absolute), parsed.AccessToken);

					var input = new QueryInput
					{
						StartTime = parsed.StartTime,
						EndTime = parsed.EndTime,
						EventFilters = new List<EventFilter>
						{
							new EventFilter
							{
								NamespaceRegex = parsed.EventNamespace
								,
								NameRegex = parsed.EventNameRegex
							}
						},
						ServerQuery = parsed.ServerQuery,
						ServerQueryType = parsed.ServerQueryType,
						MaxRowCount = parsed.MaxRowCount,
						TenantId = parsed.TenantId ?? string.Empty,
						MdsEndpoint = parsed.MdsEndpoint
					};

					// Many DGrep deployments expect TenantId; allow empty but warn.
					if (string.IsNullOrWhiteSpace(parsed.TenantId))
					{
						Console.Error.WriteLine("[warn] TenantId not provided; query may fail. Provide --tenant or env MICY_DGREP_TENANT_ID.");
					}

					var result = DGrepClientExtensions.GetRowSetResultAsync(client, input, CancellationToken.None)
						.GetAwaiter()
						.GetResult();

					var payload = new
					{
						success = true,
						queryId = result.QueryId,
						queryStatus = result.QueryStatus,
						rowSet = result.RowSet is null ? null : ToRowSetJson(result.RowSet, parsed.MaxRowCount)
					};

					Console.WriteLine(JsonSerializer.Serialize(payload, JsonOptions));
					return 0;
				}
				catch (Exception ex)
				{
					var errorPayload = new
					{
						success = false,
						error = new
						{
							message = ex.Message,
							type = ex.GetType().FullName
						}
					};

					Console.WriteLine(JsonSerializer.Serialize(errorPayload, JsonOptions));
					return 1;
				}
			}

			Console.Error.WriteLine($"Unknown command: {args[0]} (try --help)");
			return 2;
		}
		catch (Exception ex)
		{
			Console.Error.WriteLine(ex.ToString());
			return 1;
		}
	}
}
