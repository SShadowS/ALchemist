codeunit 50300 ProbeLib
{
    procedure DoLoop(): Integer
    var
        i: Integer;
        j: Integer;
        sum: Integer;
    begin
        for i := 1 to 3 do begin
            sum += i;
            for j := 1 to 2 do
                sum += 0;
        end;
        exit(sum);
    end;

    procedure Boom()
    begin
        Error('boom %1', 5);
    end;
}
